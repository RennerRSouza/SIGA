import base64
import binascii
from decimal import Decimal
from io import BytesIO
from uuid import uuid4

from django.core.files.base import ContentFile
from django.utils.text import slugify
from PIL import Image, UnidentifiedImageError
from rest_framework import serializers
from .models import (
    Inventario, ItemInventario, ClasseAtivo,
    RegraOperacionalMobile, TipoOperador
)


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
        if foto is not None and foto.size > 5 * 1024 * 1024:
            raise serializers.ValidationError('Envie uma imagem válida de até 5 MB.')
        return foto

    def validate(self, attrs):
        encoded = attrs.pop('foto_base64', '')
        if not encoded:
            return attrs
        if attrs.get('foto'):
            raise serializers.ValidationError({'foto_base64': 'Envie apenas um formato de upload.'})
        try:
            data = base64.b64decode(encoded, validate=True)
            if len(data) > 5 * 1024 * 1024:
                raise ValueError
            with Image.open(BytesIO(data)) as image:
                suffix = {'JPEG': 'jpg', 'PNG': 'png', 'GIF': 'gif', 'WEBP': 'webp'}.get(image.format)
                if not suffix or image.width * image.height > 20_000_000:
                    raise ValueError
                image.verify()
        except (ValueError, binascii.Error, OSError, SyntaxError, UnidentifiedImageError, Image.DecompressionBombError) as error:
            raise serializers.ValidationError({'foto_base64': 'Envie uma imagem válida de até 5 MB.'}) from error
        attrs['foto'] = ContentFile(data, name=f'{uuid4()}.{suffix}')
        return attrs


class InventarioSyncSerializer(serializers.ModelSerializer):
    itens = ItemInventarioSyncSerializer(many=True)
    id = serializers.UUIDField()  # Gerado no celular para idempotência
    tarefa_id = serializers.UUIDField(required=False)

    class Meta:
        model = Inventario
        fields = [
            'id', 'data_hora_inicio', 'data_hora_fim',
            'lat_long', 'itens', 'tarefa_id', 'etapa_locacao',
        ]

    def validate(self, attrs):
        request = self.context.get('request')
        usuario = request.user if request else None

        if not usuario or not usuario.is_authenticated:
            raise serializers.ValidationError("Usuário não autenticado.")

        empresa = usuario.empresa
        if not empresa:
            raise serializers.ValidationError("Usuário não está vinculado a nenhuma Empresa.")
        if bool(attrs.get('tarefa_id')) != bool(attrs.get('etapa_locacao')):
            raise serializers.ValidationError({'tarefa_id': 'Informe a tarefa e a etapa juntas.'})

        # Busca a regra operacional para o perfil do operador (Funcionário vs. Terceirizado)
        tipo_alvo = usuario.tipo_operador if usuario.tipo_operador in [TipoOperador.FUNCIONARIO, TipoOperador.TERCEIRIZADO] else TipoOperador.FUNCIONARIO
        regra = RegraOperacionalMobile.objects.filter(
            empresa=empresa,
            tipo_operador_alvo=tipo_alvo
        ).first()

        tolerancia_ia = regra.tolerancia_erro_ia_pct if regra else Decimal('10.0')
        limite_edicao = regra.limite_edicao_manual_pct if regra else (
            Decimal('10') if tipo_alvo == TipoOperador.TERCEIRIZADO else Decimal('20')
        )
        exige_justificativa = regra.exige_justificativa if regra else True

        # Valida item a item do lote
        itens_data = attrs.get('itens', [])
        if not itens_data:
            raise serializers.ValidationError("O lote de inventário deve conter ao menos um item.")

        for item in itens_data:
            codigo = item.get('classe_codigo')
            if codigo.casefold() == 'table_joint':
                codigo = 'mesa_bistro'
            # Valida se a classe pertence ao catálogo da Empresa
            catalogo = ClasseAtivo.objects.filter(empresa=empresa, somente_manual=False)
            normalizado = slugify(codigo).replace('-', '_')
            classe_ativo = (
                catalogo.filter(codigo_yolo__iexact=codigo).first()
                or catalogo.filter(codigo_yolo__iexact=normalizado).first()
                or catalogo.filter(nome_classe__iexact=codigo).first()
            )

            if not classe_ativo:
                raise serializers.ValidationError(
                    f"Classe de ativo '{codigo}' não encontrada no catálogo da empresa {empresa.razao_social}."
                )

            item['classe_ativo_instancia'] = classe_ativo

            # Cálculo de divergência da IA vs. Operador Humano
            ia = item.get('qtd_detectada_ia', 0)
            humano = item.get('qtd_confirmada_humano', 0)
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
                raise serializers.ValidationError({
                    "limite_operacional": (
                        f"A alteração manual de {divergencia_pct:.1f}% em '{classe_ativo.nome_classe}' "
                        f"excede o limite de {limite_edicao}% configurado para operadores do tipo {usuario.get_tipo_operador_display()}."
                    )
                })

        attrs['_regra_aplicada'] = regra
        attrs['_empresa'] = empresa
        return attrs
