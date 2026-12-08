import base64
import binascii
from decimal import Decimal
from io import BytesIO
from uuid import uuid4

from django.core.files.base import ContentFile
from django.utils import timezone
from django.utils.text import slugify
from PIL import Image, UnidentifiedImageError
from rest_framework import serializers
from .models import (
    Inventario, ItemInventario, ClasseAtivo,
    RegraOperacionalMobile, TipoOperador
)

MAX_EVIDENCE_BYTES = 5 * 1024 * 1024
MAX_EVIDENCE_PIXELS = 20_000_000
ALLOWED_IMAGE_FORMATS = {'JPEG': 'jpg', 'PNG': 'png', 'GIF': 'gif', 'WEBP': 'webp'}


def dentro_janela_horario(momento, horario_inicio, horario_fim):
    """Avalia se `momento` (datetime ou time) está dentro da janela [inicio, fim], suportando turno noturno."""
    if not horario_inicio or not horario_fim:
        return True
    hora_local = timezone.localtime(momento).time() if hasattr(momento, 'date') else momento
    if horario_inicio <= horario_fim:
        return horario_inicio <= hora_local <= horario_fim
    return hora_local >= horario_inicio or hora_local <= horario_fim


def _validar_imagem_bytes(data):
    if not data or len(data) > MAX_EVIDENCE_BYTES:
        raise ValueError('Tamanho inválido')
    with Image.open(BytesIO(data)) as image:
        suffix = ALLOWED_IMAGE_FORMATS.get(image.format)
        if not suffix or image.width * image.height > MAX_EVIDENCE_PIXELS:
            raise ValueError('Formato ou dimensão inválida')
        image.verify()
    return suffix


class ItemInventarioSyncSerializer(serializers.ModelSerializer):
    # Aceita o código YOLO (ex: 'mesa_bistro' ou 'gradil') ou o ID da classe
    classe_codigo = serializers.CharField(write_only=True)
    id = serializers.UUIDField(required=False)
    foto_base64 = serializers.CharField(max_length=7_000_000, required=False, allow_blank=True, write_only=True)

    class Meta:
        model = ItemInventario
        fields = [
            'id', 'classe_codigo', 'qtd_detectada_ia',
            'qtd_confirmada_humano', 'justificativa',
            'detections_json', 'foto', 'foto_base64'
        ]

    def validate_foto(self, foto):
        if foto is None:
            return foto
        if foto.size > MAX_EVIDENCE_BYTES:
            raise serializers.ValidationError('Envie uma imagem válida de até 5 MB.')
        try:
            pos = foto.tell() if hasattr(foto, 'tell') else 0
            data = foto.read()
            if hasattr(foto, 'seek'):
                foto.seek(pos)
            _validar_imagem_bytes(data)
        except (ValueError, OSError, SyntaxError, UnidentifiedImageError, Image.DecompressionBombError) as error:
            raise serializers.ValidationError('Envie uma imagem válida de até 5 MB.') from error
        return foto

    def validate(self, attrs):
        encoded = attrs.pop('foto_base64', '')
        if not encoded:
            return attrs
        if attrs.get('foto'):
            raise serializers.ValidationError({'foto_base64': 'Envie apenas um formato de upload.'})
        try:
            data = base64.b64decode(encoded, validate=True)
            suffix = _validar_imagem_bytes(data)
        except (ValueError, binascii.Error, OSError, SyntaxError, UnidentifiedImageError, Image.DecompressionBombError) as error:
            raise serializers.ValidationError({'foto_base64': 'Envie uma imagem válida de até 5 MB.'}) from error
        attrs['foto'] = ContentFile(data, name=f'{uuid4()}.{suffix}')
        return attrs


class InventarioSyncSerializer(serializers.ModelSerializer):
    itens = ItemInventarioSyncSerializer(many=True)
    id = serializers.UUIDField()  # Gerado no celular para idempotência
    tarefa_id = serializers.UUIDField(required=False)
    regra_versao = serializers.IntegerField(required=False, min_value=1, write_only=True)

    class Meta:
        model = Inventario
        fields = [
            'id', 'data_hora_inicio', 'data_hora_fim',
            'lat_long', 'itens', 'tarefa_id', 'etapa_locacao', 'regra_versao',
        ]

    def validate(self, attrs):
        request = self.context.get('request')
        usuario = request.user if request else None

        if not usuario or not usuario.is_authenticated:
            raise serializers.ValidationError("Usuário não autenticado.")

        empresa = usuario.empresa
        if not empresa:
            raise serializers.ValidationError("Usuário não está vinculado a nenhuma Empresa.")
        if attrs.get('etapa_locacao') and not attrs.get('tarefa_id'):
            raise serializers.ValidationError({'tarefa_id': 'Informe a tarefa ao enviar uma etapa de locação.'})

        inicio = attrs.get('data_hora_inicio')
        fim = attrs.get('data_hora_fim')
        if inicio and fim and fim < inicio:
            raise serializers.ValidationError({
                'data_hora_fim': 'A data/hora final não pode ser anterior ao início da captura.'
            })

        # Busca a regra operacional para o perfil do operador (Funcionário vs. Terceirizado)
        tipo_alvo = usuario.tipo_operador if usuario.tipo_operador in [TipoOperador.FUNCIONARIO, TipoOperador.TERCEIRIZADO] else TipoOperador.FUNCIONARIO
        regra = RegraOperacionalMobile.objects.filter(
            empresa=empresa,
            tipo_operador_alvo=tipo_alvo
        ).first()

        regra_versao_captura = attrs.pop('regra_versao', None)
        versao_vigente = regra.versao if regra else 1
        captura_sob_regra_antiga = (
            regra_versao_captura is not None and regra_versao_captura != versao_vigente
        )
        motivos_divergencia_regra = []

        if regra and regra.limite_horario_ativo and regra.horario_inicio and regra.horario_fim and fim:
            if not dentro_janela_horario(fim, regra.horario_inicio, regra.horario_fim):
                if captura_sob_regra_antiga:
                    motivos_divergencia_regra.append('horario_operacional')
                else:
                    raise serializers.ValidationError({
                        'horario_operacional': (
                            f"Captura registrada fora do horário permitido "
                            f"({regra.horario_inicio.strftime('%H:%M')}–{regra.horario_fim.strftime('%H:%M')}). "
                            f"Aguarde a janela operacional ou solicite ajuste da regra ao gestor."
                        )
                    })

        tolerancia_ia = regra.tolerancia_erro_ia_pct if regra else Decimal('10.0')
        limite_edicao = regra.limite_edicao_manual_pct if regra else (
            Decimal('10') if tipo_alvo == TipoOperador.TERCEIRIZADO else Decimal('20')
        )
        exige_justificativa = regra.exige_justificativa if regra else True

        # Valida item a item do lote
        itens_data = attrs.get('itens', [])
        if not itens_data:
            raise serializers.ValidationError("O lote de inventário deve conter ao menos um item.")

        etapa_locacao = attrs.get('etapa_locacao')
        if etapa_locacao in (Inventario.EtapaLocacao.ENTREGA, Inventario.EtapaLocacao.DEVOLUCAO):
            if not any(item.get('foto') for item in itens_data):
                raise serializers.ValidationError({
                    'foto': 'Foto de evidência obrigatória para lotes de entrega e retirada.'
                })

        for item in itens_data:
            codigo = (item.get('classe_codigo') or '').strip()
            if codigo.casefold() == 'table_joint':
                codigo = 'mesa_bistro'
            # Valida se a classe pertence ao catálogo da Empresa (incluindo ativos exclusivamente manuais)
            catalogo = ClasseAtivo.objects.filter(empresa=empresa)
            normalizado = slugify(codigo).replace('-', '_')
            classe_ativo = (
                catalogo.filter(codigo_yolo__iexact=codigo).exclude(codigo_yolo='').first()
                or (catalogo.filter(codigo_yolo__iexact=normalizado).exclude(codigo_yolo='').first() if normalizado else None)
                or catalogo.filter(nome_classe__iexact=codigo).first()
            )
            if not classe_ativo and codigo.isdigit():
                classe_ativo = catalogo.filter(pk=int(codigo)).first()

            if not classe_ativo:
                raise serializers.ValidationError(
                    f"Classe de ativo '{codigo}' não encontrada no catálogo da empresa {empresa.razao_social}."
                )

            item['classe_ativo_instancia'] = classe_ativo

            ia = item.get('qtd_detectada_ia', 0)
            humano = item.get('qtd_confirmada_humano', 0)
            if classe_ativo.somente_manual:
                if ia > 0:
                    raise serializers.ValidationError({
                        'qtd_detectada_ia': (
                            f"Ativo exclusivamente manual '{classe_ativo.nome_classe}' não pode registrar contagem de IA."
                        )
                    })
                continue

            # Cálculo de divergência da IA vs. Operador Humano
            delta = abs(humano - ia)
            divergencia_pct = (Decimal(delta) / Decimal(ia) * Decimal('100.0')) if ia > 0 else (Decimal('0.0') if humano == 0 else Decimal('100.0'))

            justificativa = (item.get('justificativa') or '').strip()

            # 1. Checagem de obrigatoriedade de justificativa caso supere a margem para auditoria
            if divergencia_pct > tolerancia_ia and exige_justificativa and not justificativa:
                raise serializers.ValidationError({
                    "justificativa": (
                        f"Justificativa obrigatória para '{classe_ativo.nome_classe}'. "
                        f"O ajuste manual foi de {divergencia_pct:.1f}% (margem para auditoria: {tolerancia_ia}%)."
                    )
                })

            # 2. Checagem de limite operacional do perfil (bloqueio por extrapolar margem)
            if divergencia_pct > limite_edicao:
                if captura_sob_regra_antiga:
                    motivos_divergencia_regra.append('limite_operacional')
                else:
                    raise serializers.ValidationError({
                        "limite_operacional": (
                            f"A alteração manual de {divergencia_pct:.1f}% em '{classe_ativo.nome_classe}' "
                            f"excede o limite de {limite_edicao}% configurado para operadores do tipo {usuario.get_tipo_operador_display()}."
                        )
                    })

        attrs['_regra_aplicada'] = regra
        attrs['_empresa'] = empresa
        attrs['_regra_versao_captura'] = regra_versao_captura
        attrs['_regra_alterada'] = captura_sob_regra_antiga
        attrs['_motivos_divergencia_regra'] = motivos_divergencia_regra
        return attrs
