import base64
import binascii
import uuid
from decimal import Decimal
from django.core.files.base import ContentFile
from django.utils import timezone
from rest_framework import serializers
from .models import (
    Inventario, ItemInventario, ClasseAtivo,
    RegraOperacionalMobile
)


class ItemInventarioSyncSerializer(serializers.ModelSerializer):
    # Aceita o código YOLO (ex: 'mesa_bistro', 'gradil', 'Black-Fold-Table') ou o nome da classe
    classe_codigo = serializers.CharField(write_only=True)
    id = serializers.UUIDField(required=False)
    foto_base64 = serializers.CharField(required=False, allow_blank=True, write_only=True)

    class Meta:
        model = ItemInventario
        fields = [
            'id', 'classe_codigo', 'qtd_detectada_ia',
            'qtd_confirmada_humano', 'justificativa',
            'detections_json', 'foto', 'foto_base64'
        ]


class InventarioSyncSerializer(serializers.ModelSerializer):
    itens = ItemInventarioSyncSerializer(many=True)
    id = serializers.UUIDField()  # Gerado no celular para idempotência

    class Meta:
        model = Inventario
        fields = [
            'id', 'data_hora_inicio', 'data_hora_fim',
            'lat_long', 'itens'
        ]

    def validate(self, attrs):
        request = self.context.get('request')
        usuario = request.user if request else None

        if not usuario or not usuario.is_authenticated:
            raise serializers.ValidationError("Usuário não autenticado.")

        empresa = usuario.empresa
        if not empresa:
            raise serializers.ValidationError("Usuário não está vinculado a nenhuma Empresa.")

        # Busca a regra operacional para o perfil do operador (Funcionário vs. Terceirizado)
        regra = RegraOperacionalMobile.para_usuario(usuario)

        if regra and regra.horario_inicio and regra.horario_fim:
            dt_coleta = attrs.get('data_hora_inicio')
            if dt_coleta:
                hora_coleta = timezone.localtime(dt_coleta).time()
                if not regra.horario_permitido(hora_coleta):
                    raise serializers.ValidationError({
                        "horario_operacional": (
                            f"Contagem realizada às {hora_coleta:%H:%M} fora do horário permitido "
                            f"({regra.janela_horario_formatada}) para {usuario.get_tipo_operador_display()}."
                        )
                    })

        tolerancia_ia = regra.tolerancia_erro_ia_pct if regra else Decimal('10.0')
        limite_edicao = regra.limite_edicao_manual_pct if regra else Decimal('20.0')
        exige_justificativa = regra.exige_justificativa if regra else True
        bloquear_excesso = regra.bloquear_excesso_edicao if regra else False

        # Valida item a item do lote
        itens_data = attrs.get('itens', [])
        if not itens_data:
            raise serializers.ValidationError("O lote de inventário deve conter ao menos um item.")

        for item in itens_data:
            codigo_raw = (item.get('classe_codigo') or '').strip()
            codigo_norm = codigo_raw.lower().replace('-', '_').replace(' ', '_')
            # Valida se a classe pertence ao catálogo da Empresa
            classe_ativo = (
                ClasseAtivo.objects.filter(empresa=empresa, codigo_yolo__iexact=codigo_norm).first()
                or ClasseAtivo.objects.filter(empresa=empresa, codigo_yolo__iexact=codigo_raw).first()
                or ClasseAtivo.objects.filter(empresa=empresa, nome_classe__iexact=codigo_raw).first()
            )

            if not classe_ativo:
                raise serializers.ValidationError(
                    f"Classe de ativo '{codigo_raw}' não encontrada no catálogo da empresa {empresa.razao_social}."
                )

            item['classe_ativo_instancia'] = classe_ativo

            # Decodifica foto em base64 enviada pelo app mobile, quando presente
            foto_b64 = (item.get('foto_base64') or '').strip()
            if foto_b64:
                if ',' in foto_b64 and foto_b64.startswith('data:'):
                    foto_b64 = foto_b64.split(',', 1)[1]
                try:
                    decoded = base64.b64decode(foto_b64, validate=True)
                    item['foto_arquivo'] = ContentFile(
                        decoded,
                        name=f"contagem_{uuid.uuid4().hex[:12]}.jpg",
                    )
                except (binascii.Error, ValueError):
                    raise serializers.ValidationError({"foto_base64": "Imagem base64 inválida."})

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

            # 2. Checagem opcional de trava ao exceder limite operacional do perfil
            if bloquear_excesso and divergencia_pct > limite_edicao:
                raise serializers.ValidationError({
                    "limite_operacional": (
                        f"A alteração manual de {divergencia_pct:.1f}% em '{classe_ativo.nome_classe}' "
                        f"excede o limite de {limite_edicao}% configurado para operadores do tipo {usuario.get_tipo_operador_display()}."
                    )
                })

        attrs['_regra_aplicada'] = regra
        attrs['_empresa'] = empresa
        return attrs