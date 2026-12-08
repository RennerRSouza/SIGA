import hashlib
import uuid
from collections.abc import Mapping
from decimal import Decimal
from django.shortcuts import render, get_object_or_404, redirect
from django.contrib import messages
from django.conf import settings
from django.core.exceptions import PermissionDenied
from django.http import Http404
from django.contrib.auth import authenticate
from django.contrib.auth import views as auth_views
from django.contrib.auth.mixins import LoginRequiredMixin
from django.db import IntegrityError, transaction
from django.db.models.deletion import ProtectedError
from django.db.models import Case, When, Value, IntegerField, CharField, Q
from django.db.models.functions import Cast
from django.utils import timezone
from django.utils.dateparse import parse_date
from django.urls import reverse_lazy, reverse
from django.views import View
from django.views.generic import FormView, TemplateView, ListView, CreateView, UpdateView

from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from rest_framework.permissions import IsAuthenticated, AllowAny
from rest_framework.exceptions import PermissionDenied as APIPermissionDenied, ValidationError as APIValidationError
from rest_framework.throttling import AnonRateThrottle

from .forms import (
    CadastroEmpresaForm, ClasseAtivoForm, ConviteGestorForm,
    RegraOperacionalForm, UsuarioCreateForm,
    ParametrosLocacaoForm, SolicitacaoInteresseForm, NotificacaoInternaForm
)
from .models import (
    Inventario, ItemInventario, DispositivoMovel, LogAuditoria,
    Empresa, Usuario, ClasseAtivo, RegraOperacionalMobile,
    Funcionario, Terceirizado, TipoOperador,
    ParametrosLocacao, SolicitacaoInteresse, ItemSolicitacaoInteresse,
    NotificacaoInterna, HistoricoEvento, ConviteGestor
)
from .serializers import InventarioSyncSerializer, dentro_janela_horario
from .notification_email import send_customer_update, send_notification_email
from .stock import RESERVATION_STATES, annotate_stock, calculate_stock, order_field_balance
from .access import register_user_activity, web_access_denied
from .forms import LimiteInatividadeForm


class CompanyManagerMixin(LoginRequiredMixin):
    def dispatch(self, request, *args, **kwargs):
        user = request.user
        if user.is_authenticated:
            if web_access_denied(request):
                raise PermissionDenied
            register_user_activity(user)
        return super().dispatch(request, *args, **kwargs)


@transaction.atomic
def registrar_e_verificar_dispositivo(usuario, device_uuid, device_model=''):
    """
    Registra ou atualiza um DispositivoMovel vinculado ao usuário e à sua empresa:
    - 1º dispositivo do usuário na empresa -> nasce como AUTORIZADO.
    - 2º+ dispositivo do mesmo usuário -> nasce como PENDENTE (requer homologação).
    - Dispositivo já existente -> atualiza `ultima_atuacao` (e vincula `usuario_responsavel` se vazio).
    """
    empresa = getattr(usuario, 'empresa', None)
    device_uuid = (device_uuid or '').strip()
    if not empresa or not device_uuid:
        return None, False

    Usuario.objects.select_for_update().get(pk=usuario.pk)
    modelo_limpo = (device_model or '').strip()[:100] or 'Dispositivo Mobile/Web'
    agora = timezone.now()

    dispositivo = DispositivoMovel.objects.filter(
        empresa=empresa,
        usuario_responsavel=usuario,
        uuid_dispositivo=device_uuid,
    ).first()
    if dispositivo is None:
        dispositivo = DispositivoMovel.objects.filter(
            empresa=empresa,
            usuario_responsavel__isnull=True,
            uuid_dispositivo=device_uuid,
        ).first()

    if dispositivo:
        validar_vinculo_dispositivo(dispositivo, usuario)
        if dispositivo.bloqueado_por_inatividade(usuario, empresa):
            raise PermissionDenied('Dispositivo bloqueado por inatividade. Solicite a liberação ao gestor.')
        if dispositivo.status_autorizacao != DispositivoMovel.StatusAutorizacao.AUTORIZADO:
            return dispositivo, False
        campos_update = ['ultima_atuacao']
        dispositivo.ultima_atuacao = agora
        if not dispositivo.usuario_responsavel:
            dispositivo.usuario_responsavel = usuario
            campos_update.append('usuario_responsavel')
        if device_model and (not dispositivo.modelo or dispositivo.modelo == 'Desconhecido'):
            dispositivo.modelo = modelo_limpo
            campos_update.append('modelo')
        dispositivo.save(update_fields=campos_update)
        return dispositivo, False

    ja_possui_dispositivo = DispositivoMovel.objects.filter(
        empresa=empresa,
        usuario_responsavel=usuario
    ).exists()

    status_inicial = (
        DispositivoMovel.StatusAutorizacao.PENDENTE
        if ja_possui_dispositivo
        else DispositivoMovel.StatusAutorizacao.AUTORIZADO
    )

    dispositivo, criado = DispositivoMovel.objects.get_or_create(
        empresa=empresa,
        usuario_responsavel=usuario,
        uuid_dispositivo=device_uuid,
        defaults={
            'modelo': modelo_limpo,
            'status_autorizacao': status_inicial,
            'ultima_atuacao': agora,
        },
    )
    validar_vinculo_dispositivo(dispositivo, usuario)
    return dispositivo, criado


def validar_vinculo_dispositivo(dispositivo, usuario):
    if dispositivo.empresa_id != usuario.empresa_id or (
        dispositivo.usuario_responsavel_id and dispositivo.usuario_responsavel_id != usuario.pk
    ):
        raise PermissionDenied('Dispositivo vinculado a outra conta.')


def mobile_device(request, user=None, *, from_login=False):
    user = user or request.user
    if not user.status_ativo or not user.empresa_id or not user.empresa.status_ativo:
        raise APIPermissionDenied('Usuário ou empresa desativada.')
    if user.bloqueado_por_inatividade():
        raise APIPermissionDenied('Usuário bloqueado por inatividade. Solicite a liberação ao gestor.')

    device_id = request.headers.get('X-Device-UUID')
    model = request.headers.get('X-Device-Model')
    if from_login:
        device_id = device_id or request.data.get('device_uuid')
        model = model or request.data.get('device_model')
    if device_id is None and not settings.MOBILE_DEVICE_REQUIRED:
        register_user_activity(user)
        return None
    if not isinstance(device_id, str) or not 1 <= len(device_id.strip()) <= 100:
        raise APIValidationError({'error': 'Informe um identificador de dispositivo válido.'})
    if model is not None and not isinstance(model, str):
        raise APIValidationError({'error': 'Modelo de dispositivo inválido.'})
    try:
        device, _ = registrar_e_verificar_dispositivo(user, device_id, model)
    except PermissionDenied as error:
        raise APIPermissionDenied(str(error)) from error
    if device.status_autorizacao == DispositivoMovel.StatusAutorizacao.AUTORIZADO:
        register_user_activity(user)
    return device


def mobile_policy(user, rule=None):
    profile = user.tipo_operador
    if profile == TipoOperador.GESTOR:
        profile = TipoOperador.FUNCIONARIO
    if rule is None:
        rule = RegraOperacionalMobile.objects.filter(
            empresa_id=user.empresa_id, tipo_operador_alvo=profile,
        ).first()
    now = timezone.localtime().time()
    start = rule.horario_inicio if rule and rule.limite_horario_ativo else None
    end = rule.horario_fim if rule and rule.limite_horario_ativo else None
    allowed = dentro_janela_horario(now, start, end)
    return {
        'tipo_operador_alvo': profile,
        'limite_edicao_manual_pct': float(rule.limite_edicao_manual_pct) if rule else (
            10.0 if profile == TipoOperador.TERCEIRIZADO else 20.0
        ),
        'tolerancia_erro_ia_pct': float(rule.tolerancia_erro_ia_pct) if rule else 10.0,
        'exige_justificativa': rule.exige_justificativa if rule else True,
        'bloquear_excesso_edicao': True,
        'limite_horario_ativo': bool(rule and rule.limite_horario_ativo),
        'horario_inicio': start.strftime('%H:%M') if start else None,
        'horario_fim': end.strftime('%H:%M') if end else None,
        'versao': rule.versao if rule else 1,
        'fuso_horario': timezone.get_current_timezone_name(),
        'servidor_hora_local': now.strftime('%H:%M'),
        'dentro_horario_permitido': allowed,
    }


class MobileLoginThrottle(AnonRateThrottle):
    rate = '30/min'


class MobileDeviceAPIView(APIView):
    permission_classes = [IsAuthenticated]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        self.device = mobile_device(request)
        if self.device and self.device.status_autorizacao != DispositivoMovel.StatusAutorizacao.AUTORIZADO:
            raise APIPermissionDenied('Dispositivo bloqueado ou pendente de homologação.')



# ==============================================================================
# 1. ENDPOINTS DA API REST PARA O APP MOBILE (YOLO INVENTORY SYNC)
# ==============================================================================
class LoginMobileAPIView(APIView):
    """
    Endpoint de login da API Mobile.
    Verifica se o dispositivo está bloqueado ou pendente logo no login,
    vincula o usuário responsável e atualiza a data de última atuação.
    """
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [MobileLoginThrottle]

    def post(self, request, *args, **kwargs):
        username = request.data.get('username')
        password = request.data.get('password')
        usuario = authenticate(request, username=username, password=password)

        if not usuario:
            return Response(
                {"error": "Credenciais inválidas."},
                status=status.HTTP_401_UNAUTHORIZED
            )

        if not usuario.status_ativo or not usuario.is_active:
            return Response(
                {"error": "Usuário inativo."},
                status=status.HTTP_403_FORBIDDEN
            )

        dispositivo = mobile_device(request, usuario, from_login=True)
        if dispositivo:
            if dispositivo.status_autorizacao == DispositivoMovel.StatusAutorizacao.BLOQUEADO:
                return Response(
                    {
                        "error": "Dispositivo bloqueado pela administração.",
                        "status_autorizacao": dispositivo.status_autorizacao,
                        "uuid_dispositivo": dispositivo.uuid_dispositivo,
                    },
                    status=status.HTTP_403_FORBIDDEN
                )
            if dispositivo.status_autorizacao == DispositivoMovel.StatusAutorizacao.PENDENTE:
                return Response(
                    {
                        "error": "Novo dispositivo registrado como PENDENTE. Aguarde a homologação do gestor.",
                        "status_autorizacao": dispositivo.status_autorizacao,
                        "uuid_dispositivo": dispositivo.uuid_dispositivo,
                    },
                    status=status.HTTP_403_FORBIDDEN
                )

        return Response(
            {
                "usuario": usuario.username,
                "usuario_id": str(usuario.pk),
                "empresa_id": str(usuario.empresa_id),
                "nome": usuario.get_full_name() or usuario.username,
                "tipo_operador": usuario.tipo_operador,
                "regra_operacional": mobile_policy(usuario),
                "dispositivo": {
                    "uuid": dispositivo.uuid_dispositivo if dispositivo else None,
                    "modelo": dispositivo.modelo if dispositivo else None,
                    "status_autorizacao": dispositivo.status_autorizacao if dispositivo else None,
                    "data_registro": dispositivo.data_registro.isoformat() if dispositivo else None,
                    "ultima_atuacao": dispositivo.ultima_atuacao.isoformat() if dispositivo else None,
                },
                "message": "Login realizado e dispositivo verificado com sucesso."
            },
            status=status.HTTP_200_OK
        )


class SincronizacaoAPIView(MobileDeviceAPIView):
    """
    Endpoint de sincronização offline-first do App Mobile React Native.
    Recebe lote de inventário gerado localmente com contagens YOLO.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request, *args, **kwargs):
        empresa = request.user.empresa
        dispositivo = self.device
        try:
            inventario_id = uuid.UUID(str(request.data.get('id'))) if isinstance(request.data, Mapping) else None
        except (TypeError, ValueError):
            inventario_id = None
        if inventario_id:
            existing = Inventario.objects.filter(pk=inventario_id).first()
            if existing:
                return self.resposta_reenvio(existing, request.user)

        serializer = InventarioSyncSerializer(data=request.data, context={'request': request})
        if not serializer.is_valid():
            return Response(
                {"error": "Violação de regra operacional", "detalhes": serializer.errors,
                 "regra_operacional": mobile_policy(request.user)},
                status=status.HTTP_422_UNPROCESSABLE_ENTITY
            )

        validated_data = serializer.validated_data
        regra = validated_data['_regra_aplicada']
        itens_data = validated_data['itens']

        # 3. Transação atômica e idempotente
        with transaction.atomic():
            inventario_id = validated_data['id']
            tarefa = None
            pedido = None
            etapa = validated_data.get('etapa_locacao', '')
            if tarefa_id := validated_data.get('tarefa_id'):
                tarefa = get_object_or_404(
                    NotificacaoInterna.objects.select_for_update(),
                    pk=tarefa_id, empresa=empresa, aceita_por=request.user, aceita_em__isnull=False,
                    tipo=NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL,
                )
                existing = Inventario.objects.filter(pk=inventario_id).first()
                if existing:
                    return self.resposta_reenvio(existing, request.user)
                if tarefa.solicitacao_id is None:
                    if etapa:
                        return Response(
                            {'error': 'Tarefa avulsa não possui pedido vinculado para etapa de locação.'},
                            status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                        )
                    if Inventario.objects.filter(tarefa=tarefa).exclude(
                        status_auditoria__in=[Inventario.StatusAuditoria.REJEITADO, Inventario.StatusAuditoria.REVOGADO],
                    ).exists():
                        return Response({'error': 'Já existe inventário enviado para esta tarefa.'}, status=409)
                else:
                    if not etapa:
                        return Response(
                            {'error': 'Informe a etapa da locação para tarefas vinculadas a pedido.'},
                            status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                        )
                    pedido = SolicitacaoInteresse.objects.select_for_update().filter(
                        pk=tarefa.solicitacao_id, empresa=empresa, status__in=RESERVATION_STATES,
                    ).first()
                    if pedido is None:
                        return Response({
                            'error': 'O pedido desta tarefa não está mais disponível para envio.',
                            'codigo': 'PEDIDO_INDISPONIVEL',
                        }, status=409)
                    etapas = list(pedido.inventarios_locacao.exclude(
                        status_auditoria__in=[Inventario.StatusAuditoria.REJEITADO, Inventario.StatusAuditoria.REVOGADO],
                    ).values_list('etapa_locacao', 'status_auditoria'))
                    if etapa == Inventario.EtapaLocacao.ENTREGA:
                        if any(fase == etapa for fase, _ in etapas):
                            return Response({'error': 'Já existe inventário para esta etapa.'}, status=409)
                    elif etapa == Inventario.EtapaLocacao.DEVOLUCAO:
                        if (Inventario.EtapaLocacao.ENTREGA, Inventario.StatusAuditoria.APROVADO) not in etapas:
                            return Response({'error': 'A entrega precisa ser aprovada antes da retirada.'}, status=409)
                        if any(
                            fase == etapa and st in (Inventario.StatusAuditoria.EM_ANALISE, Inventario.StatusAuditoria.DIVERGENTE)
                            for fase, st in etapas
                        ):
                            return Response({'error': 'Já existe inventário de retirada em análise.'}, status=409)
                        if not order_field_balance(pedido):
                            return Response({'error': 'A retirada deste pedido já foi totalmente encerrada.'}, status=409)

            inventario, created = Inventario.objects.get_or_create(
                id=inventario_id,
                defaults={
                    'empresa': empresa,
                    'usuario': request.user,
                    'dispositivo': dispositivo,
                    'regra_operacional': regra,
                    'tarefa': tarefa, 'solicitacao': pedido, 'etapa_locacao': etapa,
                    'data_hora_inicio': validated_data['data_hora_inicio'],
                    'data_hora_fim': validated_data['data_hora_fim'],
                    'lat_long': validated_data.get('lat_long', ''),
                    'status_auditoria': Inventario.StatusAuditoria.EM_ANALISE
                }
            )
            if inventario.empresa_id != empresa.pk or inventario.usuario_id != request.user.pk:
                raise Http404
            if not created:
                return self.resposta_reenvio(inventario, request.user)

            policy = mobile_policy(request.user, regra)
            snapshot = {
                key: value for key, value in policy.items()
                if key not in ('servidor_hora_local', 'dentro_horario_permitido')
            }
            if validated_data.get('_regra_versao_captura') is not None:
                snapshot['regra_versao_captura'] = validated_data['_regra_versao_captura']
                snapshot['regra_alterada_apos_captura'] = bool(validated_data.get('_regra_alterada'))
            if validated_data.get('_motivos_divergencia_regra'):
                snapshot['motivos_divergencia_regra'] = sorted(set(validated_data['_motivos_divergencia_regra']))
            inventario.regra_snapshot = snapshot
            inventario.save(update_fields=['regra_snapshot'])

            item_ids = [
                item.get('id') or uuid.uuid5(inventario_id, str(index))
                for index, item in enumerate(itens_data)
            ]
            if len(item_ids) != len(set(item_ids)) or ItemInventario.objects.filter(pk__in=item_ids).exists():
                transaction.set_rollback(True)
                return Response({'error': 'Identificadores de itens em conflito.'}, status=409)

            # Persiste os itens com limpeza de arquivos órfãos em caso de rollback ou falha de storage
            houve_divergencia = bool(validated_data.get('_regra_alterada'))
            saved_files = []
            try:
                for item, item_id in zip(itens_data, item_ids):
                    classe_ativo = item['classe_ativo_instancia']

                    item_obj, item_created = ItemInventario.objects.get_or_create(
                        id=item_id,
                        defaults={
                            'inventario': inventario,
                            'classe_ativo': classe_ativo,
                            'qtd_detectada_ia': item.get('qtd_detectada_ia', 0),
                            'qtd_confirmada_humano': item.get('qtd_confirmada_humano', 0),
                            'justificativa': item.get('justificativa', ''),
                            'detections_json': item.get('detections_json', []),
                            'foto': item.get('foto')
                        }
                    )
                    if not item_created:
                        for storage, file_name in saved_files:
                            try:
                                storage.delete(file_name)
                            except OSError:
                                pass
                        transaction.set_rollback(True)
                        return Response({'error': 'Identificadores de itens em conflito.'}, status=409)

                    if item_obj.foto and item_obj.foto.name:
                        saved_files.append((item_obj.foto.storage, item_obj.foto.name))

                    tolerancia = regra.tolerancia_erro_ia_pct if regra else Decimal('10.0')
                    if not classe_ativo.somente_manual and item_obj.divergencia_percentual > tolerancia:
                        houve_divergencia = True
            except OSError:
                for storage, file_name in saved_files:
                    try:
                        storage.delete(file_name)
                    except OSError:
                        pass
                transaction.set_rollback(True)
                return Response(
                    {
                        'error': 'Falha temporária ao salvar a evidência fotográfica. Tente reenviar o lote.',
                        'codigo': 'ERRO_ARMAZENAMENTO',
                    },
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            except Exception:
                for storage, file_name in saved_files:
                    try:
                        storage.delete(file_name)
                    except OSError:
                        pass
                raise

            # Se algum item ultrapassou a tolerância da IA, marca o lote como DIVERGENTE
            if houve_divergencia:
                inventario.status_auditoria = Inventario.StatusAuditoria.DIVERGENTE
                inventario.save(update_fields=['status_auditoria'])

        # 4. Retorno HTTP 201 Created
        return Response(
            {
                "id": str(inventario.id),
                "status": inventario.status_auditoria,
                "timestamp": timezone.now().isoformat(),
                "message": "Inventário sincronizado com sucesso.",
                "regra_operacional": mobile_policy(request.user, regra),
            },
            status=status.HTTP_201_CREATED
        )

    @staticmethod
    def resposta_reenvio(inventario, usuario):
        if inventario.empresa_id != usuario.empresa_id or inventario.usuario_id != usuario.pk:
            raise Http404
        return Response({
            'id': str(inventario.pk), 'status': inventario.status_auditoria,
            'message': 'Inventário já sincronizado.',
            'regra_operacional': mobile_policy(usuario),
        }, status=status.HTTP_201_CREATED)


class StatusInventarioAPIView(MobileDeviceAPIView):
    def get(self, request, pk):
        lote = get_object_or_404(
            Inventario.objects.select_related('solicitacao', 'tarefa'),
            pk=pk, empresa_id=request.user.empresa_id, usuario_id=request.user.pk,
        )
        estados = Inventario.StatusAuditoria
        pode_revogar = lote.status_auditoria in (estados.EM_ANALISE, estados.DIVERGENTE)
        pode_reenviar = lote.status_auditoria in (estados.REJEITADO, estados.REVOGADO)
        if pode_reenviar and lote.tarefa_id:
            pedido = lote.solicitacao
            pode_reenviar = bool(
                pedido and pedido.status in RESERVATION_STATES
                and lote.tarefa.aceita_por_id == request.user.pk and lote.tarefa.aceita_em
            )
            if pode_reenviar:
                ativos = pedido.inventarios_locacao.exclude(
                    status_auditoria__in=(estados.REJEITADO, estados.REVOGADO),
                )
                if lote.etapa_locacao == Inventario.EtapaLocacao.DEVOLUCAO:
                    pode_reenviar = (
                        ativos.filter(
                            etapa_locacao=Inventario.EtapaLocacao.ENTREGA, status_auditoria=estados.APROVADO,
                        ).exists()
                        and not ativos.filter(
                            etapa_locacao=Inventario.EtapaLocacao.DEVOLUCAO,
                            status_auditoria__in=(estados.EM_ANALISE, estados.DIVERGENTE),
                        ).exists()
                        and bool(order_field_balance(pedido))
                    )
                else:
                    pode_reenviar = not ativos.filter(etapa_locacao=lote.etapa_locacao).exists()
        ultimo_log = lote.logs_auditoria.select_related('usuario_auditor').first()
        response = Response({
            'id': str(lote.pk),
            'recebido': True,
            'status': lote.status_auditoria,
            'etapa_locacao': lote.etapa_locacao or None,
            'pode_revogar': pode_revogar,
            'pode_nova_tentativa': pode_reenviar,
            'parecer': ultimo_log.parecer if ultimo_log else None,
            'parecer_em': ultimo_log.data_hora.isoformat() if ultimo_log else None,
            'auditor': (
                (ultimo_log.usuario_auditor.get_full_name() or ultimo_log.usuario_auditor.username)
                if ultimo_log else None
            ),
        })
        response['Cache-Control'] = 'no-store'
        return response


class RevogarInventarioAPIView(MobileDeviceAPIView):
    def post(self, request, pk):
        estados = Inventario.StatusAuditoria
        with transaction.atomic():
            lote = get_object_or_404(
                Inventario.objects.select_for_update(), pk=pk,
                empresa_id=request.user.empresa_id, usuario_id=request.user.pk,
            )
            if lote.status_auditoria == estados.REVOGADO:
                return Response({'id': str(lote.pk), 'status': estados.REVOGADO})
            if lote.status_auditoria not in (estados.EM_ANALISE, estados.DIVERGENTE):
                return Response({'error': 'O lote já tem parecer definitivo.'}, status=409)
            lote.status_auditoria = estados.REVOGADO
            lote.save(update_fields=['status_auditoria'])
            HistoricoEvento.objects.create(
                empresa_id=lote.empresa_id, autor=request.user, solicitacao_vinculada=lote.solicitacao,
                tipo_origem=HistoricoEvento.TipoOrigem.APP_MOBILE,
                canal=HistoricoEvento.CanalComunicacao.INTERNO, acao='ENVIO_REVOGADO_PELO_OPERADOR',
                payload={'inventario': str(lote.pk)},
            )
        return Response({'id': str(lote.pk), 'status': estados.REVOGADO})


class CatalogoAtivosAPIView(MobileDeviceAPIView):
    def get(self, request):
        incluir_manuais = (request.query_params.get('incluir_manuais') or '').lower() in {'1', 'true', 'sim'}
        qs = request.user.empresa.classes_ativos.all()
        if not incluir_manuais:
            qs = qs.filter(somente_manual=False)
        assets = qs.values('id', 'nome_classe', 'codigo_yolo', 'categoria', 'somente_manual')
        return Response(list(assets))


class RegraOperacionalMobileAPIView(MobileDeviceAPIView):
    def get(self, request):
        return Response(mobile_policy(request.user))


class TarefasMobileAPIView(MobileDeviceAPIView):
    def get(self, request):
        tasks = NotificacaoInterna.objects.filter(
            empresa=request.user.empresa, tipo=NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL,
        ).filter(
            Q(aceita_por=request.user, aceita_em__isnull=False)
            | (Q(aceita_em__isnull=True) & (Q(destinatario=request.user) | Q(destinatario__isnull=True))),
        ).filter(
            Q(solicitacao__isnull=True)
            | Q(solicitacao__empresa=request.user.empresa, solicitacao__status__in=RESERVATION_STATES)
        ).select_related('solicitacao').prefetch_related('solicitacao__itens__classe_ativo').order_by('-criado_em', '-pk')

        paginado = 'page' in request.query_params or 'page_size' in request.query_params
        total = None
        page = 1
        page_size = 50
        if paginado:
            try:
                page = max(1, int(request.query_params.get('page', 1)))
                page_size = min(200, max(1, int(request.query_params.get('page_size', 50))))
            except (TypeError, ValueError):
                return Response({'error': 'Parâmetros de paginação inválidos.'}, status=400)
            total = tasks.count()
            offset = (page - 1) * page_size
            tasks = tasks[offset:offset + page_size]

        result = []
        for task in tasks:
            order = task.solicitacao
            result.append({
                'id': task.pk, 'titulo': task.titulo, 'mensagem': task.mensagem,
                'aberta': task.destinatario_id is None and not task.aceita_em, 'aceita_em': task.aceita_em,
                'solicitacao': {
                    'id': order.pk, 'cliente': order.nome_solicitante,
                    'endereco': order.endereco_evento, 'cep': order.cep_evento,
                    'inicio': order.data_inicio_evento, 'fim': order.data_fim_evento,
                    'status_logistica': order.status_logistica,
                    'itens': [str(item) for item in order.itens.all()],
                } if order else None,
            })
        if paginado:
            return Response({
                'results': result,
                'count': total,
                'page': page,
                'page_size': page_size,
                'has_next': ((page - 1) * page_size + len(result)) < total,
            })
        return Response(result)


class AceitarTarefaMobileAPIView(MobileDeviceAPIView):
    def post(self, request, pk):
        with transaction.atomic():
            task = get_object_or_404(
                NotificacaoInterna.objects.select_for_update(),
                pk=pk, empresa=request.user.empresa, tipo=NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL,
            )
            if task.destinatario_id and task.destinatario_id != request.user.pk:
                raise Http404
            if task.solicitacao_id and not SolicitacaoInteresse.objects.select_for_update().filter(
                pk=task.solicitacao_id, empresa=request.user.empresa, status__in=RESERVATION_STATES,
            ).first():
                return Response({
                    'detail': 'O pedido desta tarefa não está mais disponível para aceite.',
                    'codigo': 'PEDIDO_INDISPONIVEL',
                }, status=409)
            if task.aceita_em:
                if task.aceita_por_id == request.user.pk:
                    return Response({'id': task.pk, 'aceita_em': task.aceita_em})
                return Response({'detail': 'Tarefa já aceita.'}, status=409)
            task.aceita_por = request.user
            task.aceita_em = timezone.now()
            task.save(update_fields=['aceita_por', 'aceita_em'])
            HistoricoEvento.objects.create(
                empresa=task.empresa, autor=request.user, solicitacao_vinculada=task.solicitacao,
                tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB,
                canal=HistoricoEvento.CanalComunicacao.INTERNO, acao='TAREFA_ACEITA',
                payload={'tarefa': str(task.pk)},
            )
            notice = None
            if task.criada_por_id:
                notice = NotificacaoInterna.objects.create(
                    empresa=task.empresa, destinatario_id=task.criada_por_id,
                    solicitacao=task.solicitacao, titulo='Tarefa aceita',
                    mensagem=f'{request.user} aceitou a tarefa “{task.titulo}”.',
                )
        if notice:
            send_notification_email(notice, request)
        return Response({'id': task.pk, 'aceita_em': task.aceita_em})


# ==============================================================================
# 2. ONBOARDING E ACESSO
# ==============================================================================
class SigaLoginView(auth_views.LoginView):
    """
    Login customizado que vincula o dispositivo ao usuário responsável,
    verifica se o dispositivo está BLOQUEADO logo no login e registra
    o 2º dispositivo do mesmo usuário como PENDENTE de homologação.
    """
    template_name = 'auth/login.html'

    def get_context_data(self, **kwargs):
        return super().get_context_data(public_signup=settings.PUBLIC_SIGNUP, **kwargs)

    def form_valid(self, form):
        usuario = form.get_user()
        empresa = getattr(usuario, 'empresa', None)
        if usuario.tipo_operador != TipoOperador.GESTOR:
            form.add_error(None, 'O painel web é exclusivo para gestores. Use o aplicativo SIGA.')
            return self.form_invalid(form)
        if not usuario.status_ativo or not empresa or not empresa.status_ativo:
            form.add_error(None, 'Usuário ou empresa desativada.')
            return self.form_invalid(form)
        if usuario.bloqueado_por_inatividade():
            form.add_error(None, 'Usuário bloqueado por inatividade. Solicite a liberação ao gestor.')
            return self.form_invalid(form)

        dispositivo = None
        if empresa:
            header_uuid = (self.request.headers.get('X-Device-UUID') or '').strip()
            post_uuid = (self.request.POST.get('device_uuid') or '').strip()
            device_model = (
                self.request.POST.get('device_model')
                or self.request.headers.get('X-Device-Model')
                or ''
            ).strip()

            if not device_model:
                ua = self.request.META.get('HTTP_USER_AGENT', '')
                device_model = ua[:80] if ua else 'Navegador Web'

            if header_uuid:
                device_uuid = header_uuid
            elif post_uuid:
                device_uuid = post_uuid
            else:
                ua = self.request.META.get('HTTP_USER_AGENT', 'web')
                ip = self.request.META.get('REMOTE_ADDR', '127.0.0.1')
                hash_curto = hashlib.sha256(f"{ua}:{ip}:{usuario.username}".encode()).hexdigest()[:8].upper()
                device_uuid = f"WEB-{hash_curto}"

            try:
                dispositivo, _ = registrar_e_verificar_dispositivo(usuario, device_uuid, device_model)
            except PermissionDenied as error:
                form.add_error(None, str(error))
                return self.form_invalid(form)
            if dispositivo:
                if dispositivo.status_autorizacao == DispositivoMovel.StatusAutorizacao.BLOQUEADO:
                    form.add_error(
                        None,
                        f"Acesso negado: este dispositivo ({dispositivo.uuid_dispositivo}) está BLOQUEADO pela administração."
                    )
                    return self.form_invalid(form)

                if dispositivo.status_autorizacao == DispositivoMovel.StatusAutorizacao.PENDENTE:
                    form.add_error(
                        None,
                        f"Novo dispositivo detectado ({dispositivo.uuid_dispositivo}). "
                        f"O pedido de homologação foi registrado como PENDENTE e aguarda liberação do gestor."
                    )
                    return self.form_invalid(form)

        response = super().form_valid(form)
        if dispositivo:
            self.request.session['siga_dispositivo'] = str(dispositivo.pk)
        return response


class CadastroEmpresaView(FormView):
    def dispatch(self, request, *args, **kwargs):
        token = kwargs.get('token')
        self.convite = None
        if token:
            self.convite = get_object_or_404(self.convites_validos(), token_hash=hashlib.sha256(token.encode()).hexdigest())
        elif not settings.PUBLIC_SIGNUP:
            raise Http404
        response = super().dispatch(request, *args, **kwargs)
        if token:
            response['Referrer-Policy'] = 'no-referrer'
            response['Cache-Control'] = 'no-store'
        return response

    def convites_validos(self):
        return self.convites_disponiveis().filter(Q(empresa__isnull=True) | Q(empresa__status_ativo=True))

    @staticmethod
    def convites_disponiveis():
        return ConviteGestor.objects.filter(
            usado_em__isnull=True, revogado_em__isnull=True, expira_em__gt=timezone.now(),
        )

    def get_form_kwargs(self):
        return {**super().get_form_kwargs(), 'convite': self.convite}

    def get_template_names(self):
        if self.convite and self.convite.empresa_id:
            return ['auth/cadastro_gestor.html']
        return super().get_template_names()

    template_name = 'auth/cadastro_empresa.html'
    form_class = CadastroEmpresaForm
    success_url = reverse_lazy('login')

    def form_valid(self, form):
        try:
            with transaction.atomic():
                if self.convite:
                    claimed = self.convites_disponiveis().filter(pk=self.convite.pk).update(usado_em=timezone.now())
                    if not claimed:
                        raise Http404
                    if self.convite.empresa_id:
                        self.convite.empresa = get_object_or_404(
                            Empresa.objects.select_for_update(), pk=self.convite.empresa_id, status_ativo=True,
                        )
                self.cadastrar(form.cleaned_data)
        except IntegrityError:
            form.add_error(None, 'O usuário ou identificador já está em uso.')
            return self.form_invalid(form)
        return super().form_valid(form)

    def cadastrar(self, data):
        if self.convite and self.convite.empresa_id:
            self.criar_gestor(self.convite.empresa, data)
            messages.success(self.request, 'Conta de gestor cadastrada. Faça login para acessar o painel.')
            return
        subdominio = data['subdominio']
        schema_name = subdominio.replace('-', '_')

        with transaction.atomic():
            empresa = Empresa.objects.create(
                razao_social=data['razao_social'],
                subdominio=subdominio,
                schema_name=schema_name,
                status_ativo=True,
            )

            self.criar_gestor(empresa, data)

            RegraOperacionalMobile.objects.create(
                empresa=empresa,
                tipo_operador_alvo=TipoOperador.FUNCIONARIO,
                limite_edicao_manual_pct=Decimal('20.0'),
                tolerancia_erro_ia_pct=Decimal('10.0'),
                exige_justificativa=True,
                versao=1,
            )
            RegraOperacionalMobile.objects.create(
                empresa=empresa,
                tipo_operador_alvo=TipoOperador.TERCEIRIZADO,
                limite_edicao_manual_pct=Decimal('10.0'),
                tolerancia_erro_ia_pct=Decimal('10.0'),
                exige_justificativa=True,
                versao=1,
            )

            ClasseAtivo.objects.create(
                empresa=empresa,
                nome_classe="Mesa Bistrô",
                codigo_yolo="mesa_bistro",
                categoria="Mobiliário",
            )
            ClasseAtivo.objects.create(
                empresa=empresa,
                nome_classe="Gradil",
                codigo_yolo="gradil",
                categoria="Estruturas e Segurança",
            )

        messages.success(
            self.request,
            f"Locadora '{empresa.razao_social}' cadastrada com sucesso! Faça login com o usuário criado para gerenciar seus ativos."
        )

    @staticmethod
    def criar_gestor(empresa, data):
        Usuario.objects.create_user(
            username=data['username'], email=data['email'], password=data['password1'],
            first_name=data['first_name'], last_name=data['last_name'],
            empresa=empresa, tipo_operador=TipoOperador.GESTOR, status_ativo=True,
        )


class ConvitesGestorView(CompanyManagerMixin, View):
    def get(self, request):
        return self.render_page(request, ConviteGestorForm())

    def render_page(self, request, form, link=None):
        return render(request, 'auth/convites_gestor.html', {
            'form': form, 'link': link,
            'convites': ConviteGestor.objects.filter(empresa=request.user.empresa).order_by('-expira_em')[:50],
        })

    def post(self, request):
        empresa = request.user.empresa
        if invite_id := request.POST.get('revogar'):
            if not invite_id.isascii() or not invite_id.isdecimal() or len(invite_id) > 19:
                raise Http404
            invite = get_object_or_404(ConviteGestor, empresa=empresa, pk=invite_id)
            ConviteGestor.objects.filter(pk=invite.pk, usado_em__isnull=True, revogado_em__isnull=True).update(
                revogado_em=timezone.now(),
            )
            return redirect('convites_gestor')
        form = ConviteGestorForm(request.POST)
        if not form.is_valid():
            return self.render_page(request, form)
        _, token = ConviteGestor.emitir(form.cleaned_data['email'], empresa=empresa, emissor=request.user)
        response = self.render_page(request, ConviteGestorForm(), request.build_absolute_uri(
            reverse('aceitar_convite_gestor', kwargs={'token': token}),
        ))
        response['Cache-Control'] = 'no-store'
        return response


# ==============================================================================
# 3. DASHBOARD ANALÍTICO
# ==============================================================================
class DashboardView(CompanyManagerMixin, TemplateView):
    template_name = 'core/dashboard.html'

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        empresa = getattr(self.request.user, 'empresa', None)

        if not empresa:
            context['sem_empresa'] = True
            return context

        inventarios_qs = Inventario.objects.filter(empresa=empresa)
        total_inventarios = inventarios_qs.count()
        total_divergentes = inventarios_qs.filter(
            status_auditoria=Inventario.StatusAuditoria.DIVERGENTE
        ).count()
        total_em_analise = inventarios_qs.filter(
            status_auditoria=Inventario.StatusAuditoria.EM_ANALISE
        ).count()
        total_aprovados = inventarios_qs.filter(
            status_auditoria=Inventario.StatusAuditoria.APROVADO
        ).count()

        conformidade_ia = 100.0
        if total_inventarios > 0:
            conformidade_ia = ((total_inventarios - total_divergentes) / total_inventarios) * 100.0

        context.update({
            'empresa': empresa,
            'total_inventarios': total_inventarios,
            'total_divergentes': total_divergentes,
            'total_em_analise': total_em_analise,
            'total_aprovados': total_aprovados,
            'conformidade_ia': conformidade_ia,
            'total_ativos': ClasseAtivo.objects.filter(empresa=empresa).count(),
            'total_dispositivos': DispositivoMovel.objects.filter(empresa=empresa).count(),
            'total_usuarios': Usuario.objects.filter(empresa=empresa).count(),
            'ultimos_inventarios': inventarios_qs.select_related('usuario', 'dispositivo').order_by('-data_hora_fim')[:5],
        })
        return context


# ==============================================================================
# 4. MÓDULO DE INVENTÁRIOS E AUDITORIA (UC04)
# ==============================================================================
class InventarioListView(CompanyManagerMixin, ListView):
    model = Inventario
    template_name = 'inventarios/inventario_list.html'
    context_object_name = 'inventarios'
    paginate_by = 15

    def get_queryset(self):
        empresa = getattr(self.request.user, 'empresa', None)
        if not empresa:
            return Inventario.objects.none()

        qs = Inventario.objects.filter(empresa=empresa).select_related(
            'usuario', 'dispositivo'
        ).prefetch_related('itens__classe_ativo').order_by('-data_hora_fim')

        status_filtro = self.request.GET.get('status')
        if status_filtro and status_filtro in Inventario.StatusAuditoria.values:
            qs = qs.filter(status_auditoria=status_filtro)

        search = self.request.GET.get('q', '').strip()[:100]
        if search:
            qs = qs.annotate(id_text=Cast('id', CharField())).filter(
                Q(usuario__username__icontains=search)
                | Q(usuario__first_name__icontains=search)
                | Q(usuario__last_name__icontains=search)
                | Q(dispositivo__modelo__icontains=search)
                | Q(dispositivo__uuid_dispositivo__icontains=search)
                | Q(id_text__icontains=search)
                | Q(id_text__icontains=search.replace('-', '') or search)
                | Q(itens__classe_ativo__nome_classe__icontains=search)
            ).distinct()

        for param, lookup in (('inicio', 'gte'), ('fim', 'lte')):
            try:
                date = parse_date(self.request.GET.get(param, ''))
            except ValueError:
                date = None
            if date:
                qs = qs.filter(**{f'data_hora_fim__date__{lookup}': date})

        return qs

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        empresa = getattr(self.request.user, 'empresa', None)
        context['status_atual'] = self.request.GET.get('status', 'TODOS')
        context['status_choices'] = Inventario.StatusAuditoria.choices
        if empresa:
            context['total_divergentes'] = Inventario.objects.filter(
                empresa=empresa, status_auditoria=Inventario.StatusAuditoria.DIVERGENTE
            ).count()
        return context


class AuditoriaInventarioView(CompanyManagerMixin, View):
    template_name = 'inventarios/auditoria_detalhe.html'

    def get_object(self, inventario_id):
        empresa = getattr(self.request.user, 'empresa', None)
        return get_object_or_404(
            Inventario.objects.select_related('usuario', 'dispositivo', 'empresa'),
            id=inventario_id,
            empresa=empresa
        )

    def get(self, request, inventario_id):
        inventario = self.get_object(inventario_id)
        itens = inventario.itens.select_related('classe_ativo').all()
        logs = inventario.logs_auditoria.select_related('usuario_auditor').all()

        return render(request, self.template_name, {
            'inventario': inventario,
            'itens': itens,
            'logs': logs,
            'itens_com_foto': [item for item in itens if item.foto],
            'pedidos_locacao': SolicitacaoInteresse.objects.filter(
                empresa=request.user.empresa, status__in=RESERVATION_STATES,
            ) if request.user.tipo_operador == TipoOperador.GESTOR else (),
            'pode_auditar': request.user.tipo_operador == TipoOperador.GESTOR
            and inventario.status_auditoria in (
                Inventario.StatusAuditoria.EM_ANALISE, Inventario.StatusAuditoria.DIVERGENTE,
            ),
        })

    def post(self, request, inventario_id):
        if request.user.tipo_operador != TipoOperador.GESTOR:
            raise PermissionDenied
        acao = request.POST.get('acao')
        parecer = (request.POST.get('parecer') or '').strip()
        pedido = None

        with transaction.atomic():
            inventario = get_object_or_404(
                Inventario.objects.select_for_update(), pk=inventario_id, empresa=request.user.empresa,
            )
            if not parecer or acao not in {'APROVAR', 'REJEITAR'}:
                messages.error(request, "Informe um parecer e selecione aprovação ou rejeição.")
                return redirect('inventario_auditar', inventario_id=inventario_id)
            if inventario.status_auditoria not in (
                Inventario.StatusAuditoria.EM_ANALISE, Inventario.StatusAuditoria.DIVERGENTE,
            ):
                messages.info(request, inventario.get_status_auditoria_display())
                return redirect('inventario_auditar', inventario_id=inventario_id)
            novo_status = (
                Inventario.StatusAuditoria.APROVADO if acao == 'APROVAR'
                else Inventario.StatusAuditoria.REJEITADO
            )
            if inventario.tarefa_id:
                pedido_id = inventario.solicitacao_id if acao == 'APROVAR' else None
                etapa = inventario.etapa_locacao if acao == 'APROVAR' else None
            else:
                pedido_id = request.POST.get('solicitacao')
                etapa = request.POST.get('etapa_locacao')
            if pedido_id or etapa:
                try:
                    pedido_pk = uuid.UUID(str(pedido_id or ''))
                except ValueError:
                    pedido_pk = None
                pedido = SolicitacaoInteresse.objects.select_for_update().filter(
                    pk=pedido_pk, empresa=request.user.empresa, status__in=RESERVATION_STATES,
                ).first()
                if (
                    not pedido or etapa not in Inventario.EtapaLocacao.values
                    or novo_status != Inventario.StatusAuditoria.APROVADO
                ):
                    messages.error(request, 'Para vincular um pedido, selecione uma etapa e aprove o inventário.')
                    return redirect('inventario_auditar', inventario_id=inventario_id)
                etapas = list(pedido.inventarios_locacao.filter(
                    status_auditoria=Inventario.StatusAuditoria.APROVADO,
                ).values_list('etapa_locacao', flat=True))
                if etapa == Inventario.EtapaLocacao.ENTREGA and etapa in etapas:
                    messages.error(request, 'A entrega deste pedido já foi registrada.')
                    return redirect('inventario_auditar', inventario_id=inventario_id)
                if etapa == Inventario.EtapaLocacao.DEVOLUCAO and Inventario.EtapaLocacao.ENTREGA not in etapas:
                    messages.error(request, 'A entrega deve ser registrada antes da retirada. Cada etapa aceita um inventário.')
                    return redirect('inventario_auditar', inventario_id=inventario_id)
                quantidades = {}
                for item in inventario.itens.all():
                    quantidades[item.classe_ativo_id] = (
                        quantidades.get(item.classe_ativo_id, 0) + item.qtd_confirmada_humano
                    )
                solicitadas = {
                    item.classe_ativo_id: item.quantidade_solicitada
                    for item in pedido.itens.all()
                }
                autorizar_excedente = (request.POST.get('autorizar_excedente') or '').lower() in {'1', 'true', 'on', 'sim'}
                modo_devolucao = (request.POST.get('modo_devolucao') or '').upper()
                evento_acao = 'ETAPA_LOGISTICA_CONCLUIDA'
                evento_extra = {}
                encerrar_retirada = True

                if etapa == Inventario.EtapaLocacao.ENTREGA:
                    excedentes = {
                        classe_id: quantidade - solicitadas.get(classe_id, 0)
                        for classe_id, quantidade in quantidades.items()
                        if quantidade > solicitadas.get(classe_id, 0)
                    }
                    if excedentes:
                        if not autorizar_excedente:
                            messages.error(request, 'A entrega contém ativos sem reserva ou quantidades acima da reserva.')
                            return redirect('inventario_auditar', inventario_id=inventario_id)
                        ativos_entrega = list(ClasseAtivo.objects.select_for_update().filter(
                            empresa=pedido.empresa, pk__in=quantidades.keys(),
                        ))
                        disponibilidade = calculate_stock(
                            ativos_entrega, pedido.data_inicio_evento, pedido.data_fim_evento,
                            company=pedido.empresa, exclude_order=pedido.pk,
                        )
                        for ativo in ativos_entrega:
                            disp = disponibilidade[ativo.pk][0]
                            if disp is not None and quantidades.get(ativo.pk, 0) > disp:
                                messages.error(
                                    request,
                                    f'Excedente indisponível para {ativo.nome_classe}: disponível {disp}, entrega {quantidades[ativo.pk]}.',
                                )
                                return redirect('inventario_auditar', inventario_id=inventario_id)
                        evento_extra['excedente_autorizado'] = True
                        evento_extra['excedentes'] = {str(k): v for k, v in excedentes.items()}
                    elif any(
                        quantidades.get(classe_id, 0) < quantidade
                        for classe_id, quantidade in solicitadas.items()
                    ):
                        messages.error(request, 'A contagem confirmada precisa cobrir todos os itens do pedido.')
                        return redirect('inventario_auditar', inventario_id=inventario_id)

                if etapa == Inventario.EtapaLocacao.DEVOLUCAO:
                    pendente = order_field_balance(pedido)
                    if not pendente:
                        messages.error(request, 'A retirada deste pedido já foi totalmente encerrada.')
                        return redirect('inventario_auditar', inventario_id=inventario_id)
                    if any(
                        qtd > pendente.get(classe_id, 0)
                        for classe_id, qtd in quantidades.items()
                        if qtd > 0
                    ):
                        messages.error(request, 'A retirada excede o saldo ainda em campo para este pedido.')
                        return redirect('inventario_auditar', inventario_id=inventario_id)
                    faltantes = {
                        classe_id: qtd_pend - quantidades.get(classe_id, 0)
                        for classe_id, qtd_pend in pendente.items()
                        if qtd_pend > quantidades.get(classe_id, 0)
                    }
                    if faltantes:
                        if modo_devolucao == 'PARCIAL':
                            encerrar_retirada = False
                            evento_acao = 'DEVOLUCAO_PARCIAL_APROVADA'
                            evento_extra['faltantes'] = {str(k): v for k, v in faltantes.items()}
                        elif modo_devolucao == 'PERDA':
                            evento_acao = 'PERDA_REGISTRADA_NA_DEVOLUCAO'
                            evento_extra['perdas'] = {str(k): v for k, v in faltantes.items()}
                            itens_por_classe = {}
                            for it in inventario.itens.all():
                                itens_por_classe.setdefault(it.classe_ativo_id, it)
                            for classe_id, qtd_perdida in faltantes.items():
                                item_alvo = itens_por_classe.get(classe_id)
                                if item_alvo is None:
                                    ItemInventario.objects.create(
                                        inventario=inventario,
                                        classe_ativo_id=classe_id,
                                        qtd_detectada_ia=0,
                                        qtd_confirmada_humano=0,
                                        qtd_perda=qtd_perdida,
                                        justificativa=parecer,
                                    )
                                else:
                                    item_alvo.qtd_perda = (item_alvo.qtd_perda or 0) + qtd_perdida
                                    item_alvo.save(update_fields=['qtd_perda'])
                                ativo_obj = ClasseAtivo.objects.select_for_update().get(pk=classe_id)
                                if ativo_obj.estoque_total is not None:
                                    ativo_obj.estoque_total = max(0, ativo_obj.estoque_total - qtd_perdida)
                                    ativo_obj.save(update_fields=['estoque_total'])
                        else:
                            messages.error(
                                request,
                                'A retirada deve conferir com a entrega aprovada. Selecione devolução parcial, registre a perda ou rejeite o lote para nova conferência.',
                            )
                            return redirect('inventario_auditar', inventario_id=inventario_id)

                inventario.solicitacao = pedido
                inventario.etapa_locacao = etapa
                if etapa == Inventario.EtapaLocacao.ENTREGA:
                    pedido.status_logistica = SolicitacaoInteresse.StatusLogistica.ENTREGA_REALIZADA
                elif encerrar_retirada:
                    pedido.status_logistica = SolicitacaoInteresse.StatusLogistica.RETIRADA_REALIZADA
                else:
                    pedido.status_logistica = SolicitacaoInteresse.StatusLogistica.RETIRADA_CAMINHO
                pedido.save(update_fields=['status_logistica', 'atualizado_em'])
                HistoricoEvento.objects.create(
                    empresa=pedido.empresa, autor=request.user, solicitacao_vinculada=pedido,
                    tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB,
                    canal=HistoricoEvento.CanalComunicacao.INTERNO,
                    acao=evento_acao,
                    payload={'status': pedido.status_logistica, 'inventario': str(inventario.pk), **evento_extra},
                )
            inventario.status_auditoria = novo_status
            inventario.save(update_fields=['status_auditoria', 'solicitacao', 'etapa_locacao'])

            LogAuditoria.objects.create(
                inventario=inventario,
                usuario_auditor=request.user,
                parecer=parecer
            )

        if pedido:
            send_customer_update(pedido, request.user)
        status_label = "aprovado" if novo_status == Inventario.StatusAuditoria.APROVADO else "rejeitado"
        messages.success(request, f"Inventário avaliado com sucesso! Status alterado para: {status_label.upper()}.")
        return redirect('inventario_auditar', inventario_id=inventario.id)


# ==============================================================================
# 5. MÓDULO DE ATIVOS (UC03)
# ==============================================================================
class ClasseAtivoListView(CompanyManagerMixin, ListView):
    model = ClasseAtivo
    template_name = 'ativos/ativo_list.html'
    context_object_name = 'ativos'

    def get_queryset(self):
        empresa = getattr(self.request.user, 'empresa', None)
        return ClasseAtivo.objects.filter(empresa=empresa).order_by('nome_classe') if empresa else ClasseAtivo.objects.none()

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        today = timezone.localdate()
        annotate_stock(context['ativos'], self.request.user.empresa, today, today)
        return context


class ClasseAtivoCreateView(CompanyManagerMixin, CreateView):
    model = ClasseAtivo
    form_class = ClasseAtivoForm
    template_name = 'ativos/ativo_form.html'
    success_url = reverse_lazy('ativo_list')

    def get_form_kwargs(self):
        kwargs = super().get_form_kwargs()
        kwargs['instance'] = ClasseAtivo(empresa=self.request.user.empresa)
        return kwargs

    def form_valid(self, form):
        messages.success(self.request, f"Ativo '{form.instance.nome_classe}' cadastrado com sucesso!")
        return super().form_valid(form)


class ClasseAtivoUpdateView(CompanyManagerMixin, UpdateView):
    model = ClasseAtivo
    form_class = ClasseAtivoForm
    template_name = 'ativos/ativo_form.html'
    success_url = reverse_lazy('ativo_list')

    def get_queryset(self):
        empresa = getattr(self.request.user, 'empresa', None)
        return ClasseAtivo.objects.filter(empresa=empresa)


class ClasseAtivoDeleteView(CompanyManagerMixin, View):
    def get(self, request, pk):
        asset = get_object_or_404(ClasseAtivo, pk=pk, empresa=request.user.empresa)
        return render(request, 'ativos/ativo_confirm_delete.html', {'ativo': asset})

    def post(self, request, pk):
        asset = get_object_or_404(ClasseAtivo, pk=pk, empresa=request.user.empresa)
        try:
            asset.delete()
        except ProtectedError:
            messages.error(request, 'Este ativo está vinculado a inventários ou solicitações e precisa permanecer no histórico.')
        else:
            messages.success(request, 'Ativo excluído do catálogo.')
        return redirect('ativo_list')


class LimiteInatividadeView(CompanyManagerMixin, View):
    campo = None
    destino = None

    def post(self, request):
        form = LimiteInatividadeForm(request.POST)
        if form.is_valid():
            Empresa.objects.filter(pk=request.user.empresa_id).update(**{self.campo: form.cleaned_data['dias']})
            messages.success(request, 'Regra de inatividade atualizada.')
        else:
            messages.error(request, form.errors['dias'][0])
        return redirect(self.destino)


# ==============================================================================
# 6. MÓDULO DE USUÁRIOS E EQUIPE (UC01)
# ==============================================================================
class UsuarioListView(CompanyManagerMixin, ListView):
    model = Usuario
    template_name = 'usuarios/usuario_list.html'
    context_object_name = 'usuarios'

    def get_queryset(self):
        empresa = getattr(self.request.user, 'empresa', None)
        if not empresa:
            return Usuario.objects.none()
        return Usuario.objects.filter(empresa=empresa).select_related(
            'perfil_funcionario', 'perfil_terceirizado', 'empresa',
        ).order_by('-date_joined')

    def get_context_data(self, **kwargs):
        return super().get_context_data(
            regra_inatividade=LimiteInatividadeForm(initial={
                'dias': self.request.user.empresa.dias_inatividade_terceirizado,
            }),
            **kwargs,
        )


class UsuarioCreateView(CompanyManagerMixin, FormView):
    template_name = 'usuarios/usuario_form.html'
    form_class = UsuarioCreateForm
    success_url = reverse_lazy('usuario_list')

    def form_valid(self, form):
        empresa = self.request.user.empresa
        data = form.cleaned_data

        with transaction.atomic():
            user = Usuario.objects.create_user(
                username=data['username'],
                email=data['email'],
                password=data['password'],
                first_name=data['first_name'],
                last_name=data['last_name'],
                empresa=empresa,
                tipo_operador=data['tipo_operador'],
                status_ativo=True,
            )

            if data['tipo_operador'] == TipoOperador.FUNCIONARIO:
                Funcionario.objects.create(
                    usuario=user,
                    matricula=data['matricula'],
                    departamento=data.get('departamento', '')
                )
            elif data['tipo_operador'] == TipoOperador.TERCEIRIZADO:
                Terceirizado.objects.create(
                    usuario=user,
                    empresa_prestadora=data.get('empresa_prestadora') or 'Prestadora Externa',
                    tipo_contrato=data.get('tipo_contrato') or Terceirizado.TipoContrato.TEMPORARIO,
                    dias_acesso_ano=data.get('dias_acesso_ano') or 365,
                    data_fim_contrato=data.get('data_fim_contrato') or timezone.now().date()
                )

        messages.success(self.request, f"Usuário '{user.username}' adicionado à equipe com sucesso!")
        return super().form_valid(form)


class UsuarioToggleStatusView(CompanyManagerMixin, View):
    def post(self, request, pk):
        empresa = request.user.empresa
        user = get_object_or_404(Usuario, pk=pk, empresa=empresa)
        if user.pk == request.user.pk:
            messages.error(request, 'Você não pode desativar a própria conta.')
            return redirect('usuario_list')
        action = request.POST.get('acao')
        user.status_ativo = action == 'ATIVAR' if action in {'ATIVAR', 'BLOQUEAR'} else not user.status_ativo
        fields = ['status_ativo']
        if user.status_ativo:
            user.ultima_atividade = timezone.now()
            fields.append('ultima_atividade')
        user.save(update_fields=fields)
        status_txt = "ativado" if user.status_ativo else "desativado"
        messages.info(request, f"Usuário '{user.username}' {status_txt}.")
        return redirect('usuario_list')


# ==============================================================================
# 7. MÓDULO DE REGRAS OPERACIONAIS (UC02)
# ==============================================================================
class RegraOperacionalView(CompanyManagerMixin, View):
    template_name = 'regras/regras_form.html'

    def get_regras(self, empresa):
        regra_func, _ = RegraOperacionalMobile.objects.get_or_create(
            empresa=empresa, tipo_operador_alvo=TipoOperador.FUNCIONARIO,
            defaults={'limite_edicao_manual_pct': Decimal('20.0'), 'tolerancia_erro_ia_pct': Decimal('10.0')}
        )
        regra_terc, _ = RegraOperacionalMobile.objects.get_or_create(
            empresa=empresa, tipo_operador_alvo=TipoOperador.TERCEIRIZADO,
            defaults={'limite_edicao_manual_pct': Decimal('10.0'), 'tolerancia_erro_ia_pct': Decimal('10.0')}
        )
        return regra_func, regra_terc

    def get(self, request):
        empresa = request.user.empresa
        regra_func, regra_terc = self.get_regras(empresa)
        return render(request, self.template_name, {
            'form_func': RegraOperacionalForm(instance=regra_func, prefix='func'),
            'form_terc': RegraOperacionalForm(instance=regra_terc, prefix='terc'),
        })

    def post(self, request):
        empresa = request.user.empresa
        regra_func, regra_terc = self.get_regras(empresa)
        form_func = RegraOperacionalForm(request.POST, instance=regra_func, prefix='func')
        form_terc = RegraOperacionalForm(request.POST, instance=regra_terc, prefix='terc')

        if form_func.is_valid() and form_terc.is_valid():
            with transaction.atomic():
                rf = form_func.save(commit=False)
                rf.versao += 1
                rf.save()

                rt = form_terc.save(commit=False)
                rt.versao += 1
                rt.save()

            messages.success(request, "Regras operacionais da IA e limites de perfil atualizados com sucesso!")
            return redirect('regras_config')

        return render(request, self.template_name, {
            'form_func': form_func,
            'form_terc': form_terc,
        })


# ==============================================================================
# 8. MÓDULO DE DISPOSITIVOS MÓVEIS (UC05)
# ==============================================================================
class DispositivoListView(CompanyManagerMixin, ListView):
    model = DispositivoMovel
    template_name = 'dispositivos/dispositivo_list.html'
    context_object_name = 'dispositivos'

    def get_queryset(self):
        empresa = getattr(self.request.user, 'empresa', None)
        if not empresa:
            return DispositivoMovel.objects.none()

        return (
            DispositivoMovel.objects.filter(empresa=empresa)
            .select_related('usuario_responsavel', 'empresa')
            .annotate(
                ordem_pendente=Case(
                    When(status_autorizacao=DispositivoMovel.StatusAutorizacao.PENDENTE, then=Value(0)),
                    default=Value(1),
                    output_field=IntegerField(),
                )
            )
            .order_by('ordem_pendente', '-ultima_atuacao')
        )

    def get_context_data(self, **kwargs):
        return super().get_context_data(
            regra_inatividade=LimiteInatividadeForm(initial={
                'dias': self.request.user.empresa.dias_inatividade_dispositivo,
            }),
            **kwargs,
        )


class DispositivoToggleStatusView(CompanyManagerMixin, View):
    def post(self, request, pk):
        empresa = request.user.empresa
        disp = get_object_or_404(DispositivoMovel, pk=pk, empresa=empresa)
        acao = request.POST.get('acao')

        if acao == 'BLOQUEAR':
            disp.status_autorizacao = DispositivoMovel.StatusAutorizacao.BLOQUEADO
        elif acao == 'AUTORIZAR':
            disp.status_autorizacao = DispositivoMovel.StatusAutorizacao.AUTORIZADO
        else:
            if disp.status_autorizacao == DispositivoMovel.StatusAutorizacao.AUTORIZADO:
                disp.status_autorizacao = DispositivoMovel.StatusAutorizacao.BLOQUEADO
            else:
                disp.status_autorizacao = DispositivoMovel.StatusAutorizacao.AUTORIZADO

        if disp.status_autorizacao == DispositivoMovel.StatusAutorizacao.AUTORIZADO:
            disp.reativado_em = timezone.now()
        disp.save(update_fields=['status_autorizacao', 'reativado_em'])
        messages.info(request, f"Dispositivo '{disp.modelo or disp.uuid_dispositivo}' agora está {disp.status_autorizacao}.")
        return redirect('dispositivo_list')

# ==============================================================================
# 9. PILAR 1: PORTAL EXTERNO (VITRINE RFQ) E ESTEIRA DE TRIAGEM LOGÍSTICA
# ==============================================================================
class PortalVitrinePublicaView(View):
    """
    Vitrine pública parametrizada (/portal/<subdominio>/) onde o cliente externo
    consulta os ativos da locadora e envia uma Manifestação de Interesse (RFQ)
    sem compromisso contratual imediato.
    """
    template_name = 'portal/vitrine_publica.html'

    def get_empresa_e_parametros(self, subdominio):
        empresa = get_object_or_404(Empresa, subdominio__iexact=subdominio, status_ativo=True)
        parametros, _ = ParametrosLocacao.objects.get_or_create(empresa=empresa)
        return empresa, parametros

    def render_portal(self, request, empresa, ativos, context):
        today = timezone.localdate()
        dates = request.POST if request.method == 'POST' else request.GET
        try:
            start = parse_date(dates.get('data_inicio_evento', '')) or today
            end = parse_date(dates.get('data_fim_evento', '')) or start
        except ValueError:
            start = end = today
        annotate_stock(ativos, empresa, start, max(start, end))
        return render(request, self.template_name, context)

    def get(self, request, subdominio):
        empresa, parametros = self.get_empresa_e_parametros(subdominio)
        ativos = ClasseAtivo.objects.filter(empresa=empresa).order_by('nome_classe')
        form = SolicitacaoInteresseForm(empresa=empresa, initial={
            'telefone_whatsapp': request.GET.get('wpp', ''),
            'nome_solicitante': request.GET.get('nome', ''),
            'data_inicio_evento': request.GET.get('data_inicio_evento', ''),
            'data_fim_evento': request.GET.get('data_fim_evento', ''),
        })
        return self.render_portal(request, empresa, ativos, {
            'empresa': empresa,
            'parametros': parametros,
            'ativos': ativos,
            'form': form,
            'token_wpp': request.GET.get('token', ''),
        })

    def post(self, request, subdominio):
        empresa, parametros = self.get_empresa_e_parametros(subdominio)
        ativos = ClasseAtivo.objects.filter(empresa=empresa).order_by('nome_classe')
        form = SolicitacaoInteresseForm(request.POST, empresa=empresa)

        # Coleta e valida quantidades dos ativos selecionados na vitrine
        itens_selecionados = []
        erro_itens = None
        for ativo in ativos:
            raw_qtd = request.POST.get(f'qtd_ativo_{ativo.id}', '0').strip()
            qtd = int(raw_qtd) if raw_qtd.isdigit() else 0
            if qtd > 0:
                if qtd < ativo.limite_minimo_itens or qtd > ativo.limite_maximo_itens:
                    erro_itens = (
                        f"O ativo '{ativo.nome_classe}' exige quantidade entre "
                        f"{ativo.limite_minimo_itens} e {ativo.limite_maximo_itens} unidades."
                    )
                    break
                itens_selecionados.append((ativo, qtd))

        if not itens_selecionados and not erro_itens:
            erro_itens = "Selecione ao menos um ativo e informe a quantidade desejada para o evento."

        if form.is_valid() and not erro_itens:
            with transaction.atomic():
                solicitacao = form.save(commit=False)
                solicitacao.empresa = empresa
                solicitacao.token_rastreio = request.POST.get('token_wpp', '') or uuid.uuid4().hex[:12]
                solicitacao.save()

                resumo_itens = {}
                for ativo, qtd in itens_selecionados:
                    ItemSolicitacaoInteresse.objects.create(
                        solicitacao=solicitacao,
                        classe_ativo=ativo,
                        quantidade_solicitada=qtd
                    )
                    resumo_itens[ativo.nome_classe] = qtd

                # Pilar 4: Registra na Trilha de Auditoria Imutável (Append-Only)
                HistoricoEvento.objects.create(
                    empresa=empresa,
                    tipo_origem=HistoricoEvento.TipoOrigem.PORTAL_EXTERNO,
                    canal=HistoricoEvento.CanalComunicacao.INTERNO,
                    solicitacao_vinculada=solicitacao,
                    acao='SOLICITACAO_CRIADA',
                    payload={
                        'solicitante': solicitacao.nome_solicitante,
                        'whatsapp': solicitacao.telefone_whatsapp,
                        'data_inicio': str(solicitacao.data_inicio_evento),
                        'itens': resumo_itens,
                    }
                )

            return self.render_portal(request, empresa, ativos, {
                'empresa': empresa,
                'parametros': parametros,
                'ativos': ativos,
                'sucesso_solicitacao': solicitacao,
            })

        return self.render_portal(request, empresa, ativos, {
            'empresa': empresa,
            'parametros': parametros,
            'ativos': ativos,
            'form': form,
            'erro_itens': erro_itens,
            'token_wpp': request.POST.get('token_wpp', ''),
        })


class SolicitacaoListView(CompanyManagerMixin, ListView):
    """Painel do Gestor com a esteira de Manifestações de Interesse (RFQ) e parâmetros da vitrine."""
    model = SolicitacaoInteresse
    template_name = 'solicitacoes/solicitacao_list.html'
    context_object_name = 'solicitacoes'

    def get_queryset(self):
        empresa = getattr(self.request.user, 'empresa', None)
        if not empresa:
            return SolicitacaoInteresse.objects.none()
        qs = SolicitacaoInteresse.objects.filter(empresa=empresa).prefetch_related(
            'itens__classe_ativo', 'inventarios_locacao',
        )
        status_f = self.request.GET.get('status')
        if status_f and status_f in SolicitacaoInteresse.StatusEsteira.values:
            qs = qs.filter(status=status_f)
        return qs

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        empresa = getattr(self.request.user, 'empresa', None)
        if empresa:
            parametros, _ = ParametrosLocacao.objects.get_or_create(empresa=empresa)
            context['form_parametros'] = ParametrosLocacaoForm(instance=parametros)
            context['parametros'] = parametros
        context['status_atual'] = self.request.GET.get('status', 'TODOS')
        context['status_choices'] = SolicitacaoInteresse.StatusEsteira.choices
        return context

    def post(self, request, *args, **kwargs):
        empresa = getattr(request.user, 'empresa', None)
        parametros, _ = ParametrosLocacao.objects.get_or_create(empresa=empresa)
        form = ParametrosLocacaoForm(request.POST, instance=parametros)
        if form.is_valid():
            form.save()
            HistoricoEvento.objects.create(
                empresa=empresa,
                tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB,
                canal=HistoricoEvento.CanalComunicacao.INTERNO,
                autor=request.user,
                acao='PARAMETROS_VITRINE_ATUALIZADOS',
                payload={'regiao': parametros.regiao, 'dias_antecedencia_min': parametros.dias_antecedencia_min}
            )
            messages.success(request, "Parâmetros da Vitrine Pública atualizados com sucesso!")
        else:
            messages.error(request, "Erro ao atualizar parâmetros da vitrine.")
        return redirect('solicitacao_list')


class SolicitacaoTriagemUpdateView(CompanyManagerMixin, View):
    """Avança ou cancela uma Solicitação de Interesse na esteira logística e grava no Audit Trail."""
    def post(self, request, pk):
        empresa = request.user.empresa
        solicitacao = get_object_or_404(SolicitacaoInteresse, pk=pk, empresa=empresa)
        occurrence = request.POST.get('ocorrencia')
        if occurrence:
            return self.record_dispatch(request, solicitacao, occurrence)
        novo_status = request.POST.get('status')
        parecer = (request.POST.get('parecer_logistica') or '').strip()
        cliente_vip = request.POST.get('cliente_vip') == 'on'

        if novo_status in SolicitacaoInteresse.StatusEsteira.values:
            with transaction.atomic():
                solicitacao = SolicitacaoInteresse.objects.select_for_update().get(pk=solicitacao.pk)
                status_anterior = solicitacao.status
                stages = set(solicitacao.inventarios_locacao.filter(
                    status_auditoria=Inventario.StatusAuditoria.APROVADO,
                ).values_list('etapa_locacao', flat=True))
                if novo_status not in RESERVATION_STATES and Inventario.EtapaLocacao.ENTREGA in stages:
                    messages.error(request, 'Um pedido com entrega registrada deve permanecer no histórico de locações.')
                    return redirect('solicitacao_list')
                if novo_status in RESERVATION_STATES and status_anterior not in RESERVATION_STATES:
                    requested = {}
                    for item in solicitacao.itens.all():
                        requested[item.classe_ativo_id] = (
                            requested.get(item.classe_ativo_id, 0) + item.quantidade_solicitada
                        )
                    assets = list(ClasseAtivo.objects.select_for_update().filter(
                        empresa=empresa, pk__in=requested,
                    ).order_by('pk'))
                    availability = calculate_stock(
                        assets, solicitacao.data_inicio_evento, solicitacao.data_fim_evento,
                        company=empresa, exclude_order=solicitacao.pk,
                    )
                    for asset in assets:
                        available, _ = availability[asset.pk]
                        if available is not None and available < requested[asset.pk]:
                            messages.error(request, f'Estoque insuficiente de {asset.nome_classe} para o período.')
                            return redirect('solicitacao_list')
                solicitacao.status = novo_status
                solicitacao.parecer_logistica = parecer
                solicitacao.cliente_vip = cliente_vip
                solicitacao.save()

                HistoricoEvento.objects.create(
                    empresa=empresa,
                    tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB,
                    canal=HistoricoEvento.CanalComunicacao.INTERNO,
                    solicitacao_vinculada=solicitacao,
                    autor=request.user,
                    acao='STATUS_ESTEIRA_ALTERADO',
                    payload={
                        'de': status_anterior,
                        'para': novo_status,
                        'parecer_logistica': parecer,
                        'cliente_vip': cliente_vip,
                    }
                )

                if cliente_vip:
                    NotificacaoInterna.objects.create(
                        empresa=empresa,
                        tipo=NotificacaoInterna.TipoNotificacao.ALERTA_CRITICO,
                        titulo=f"Solicitação Corporativa VIP: {solicitacao.nome_solicitante}",
                        mensagem=f"Demanda marcada como prioritária ({solicitacao.get_status_display()}). Evento em {solicitacao.data_inicio_evento:%d/%m/%Y}."
                    )

            messages.success(request, f"Solicitação de '{solicitacao.nome_solicitante}' movida para {solicitacao.get_status_display()}.")
        return redirect('solicitacao_list')

    def record_dispatch(self, request, order, occurrence):
        stages = SolicitacaoInteresse.StatusLogistica
        transitions = {
            stages.AGUARDANDO: stages.ENTREGA_CAMINHO,
            stages.ENTREGA_REALIZADA: stages.RETIRADA_CAMINHO,
        }
        with transaction.atomic():
            order = SolicitacaoInteresse.objects.select_for_update().get(pk=order.pk)
            if order.status not in RESERVATION_STATES or transitions.get(order.status_logistica) != occurrence:
                messages.error(request, 'Esta etapa de deslocamento não está disponível.')
                return redirect('solicitacao_list')
            order.status_logistica = occurrence
            order.save(update_fields=['status_logistica', 'atualizado_em'])
            HistoricoEvento.objects.create(
                empresa=order.empresa, solicitacao_vinculada=order, autor=request.user,
                tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB,
                canal=HistoricoEvento.CanalComunicacao.INTERNO,
                acao='DESLOCAMENTO_REGISTRADO', payload={'status': occurrence},
            )
        send_customer_update(order, request.user)
        messages.success(request, order.get_status_logistica_display())
        return redirect('solicitacao_list')


# ==============================================================================
# 10. PILAR 2 & 4: CENTRAL DE NOTIFICAÇÕES, DIGEST EXECUTIVO E TRILHA DE AUDITORIA
# ==============================================================================
class CentralNotificacoesView(CompanyManagerMixin, View):
    """
    Exibe o Mural de Comunicados para a equipe, Alertas Críticos Anti-Ruído para o Diretor,
    disparo do Resumo Executivo Diário (Digest) e a Trilha Imutável de Eventos (Audit Trail).
    """
    template_name = 'notificacoes/central_notificacoes.html'

    def get(self, request, form=None):
        empresa = request.user.empresa
        notifications = NotificacaoInterna.objects.filter(empresa=empresa).select_related(
            'destinatario', 'solicitacao', 'aceita_por',
        ).prefetch_related('solicitacao__itens__classe_ativo')
        events = HistoricoEvento.objects.filter(empresa=empresa).select_related('autor')[:40]
        return render(request, self.template_name, {
            'notificacoes': notifications[:30],
            'eventos': events,
            'notificacoes_simuladas': (
                HistoricoEvento.objects.filter(empresa=empresa, acao='NOTIFICACAO_SIMULADA')[:30]
                if settings.NOTIFICATION_PREVIEW else None
            ),
            'form': form if form is not None else NotificacaoInternaForm(empresa=empresa),
            'gerencia_notificacoes': True,
            'whatsapp_webhook_enabled': settings.WHATSAPP_WEBHOOK_ENABLED,
        })

    def post(self, request):
        empresa = request.user.empresa
        acao = request.POST.get('acao')

        if acao == 'GERAR_DIGEST':
            # Consolida indicadores executivos para o Dono/Diretor (Filtro Anti-Ruído)
            hoje = timezone.now().date()
            limite_vencimento = hoje + timezone.timedelta(days=15)
            novas_rfq = SolicitacaoInteresse.objects.filter(
                empresa=empresa, status=SolicitacaoInteresse.StatusEsteira.RECEBIDO
            ).count()
            divergencias_abertas = Inventario.objects.filter(
                empresa=empresa, status_auditoria=Inventario.StatusAuditoria.DIVERGENTE
            ).count()
            contratos_vencendo = Terceirizado.objects.filter(
                usuario__empresa=empresa, data_fim_contrato__lte=limite_vencimento
            ).count()

            resumo_texto = (
                f"Resumo Executivo Matinal ({hoje:%d/%m/%Y}): "
                f"{novas_rfq} nova(s) manifestação(ões) de interesse aguardando triagem | "
                f"{divergencias_abertas} divergência(s) crítica(s) pendente(s) | "
                f"{contratos_vencendo} contrato(s) de terceirizados vencendo nos próximos 15 dias."
            )

            with transaction.atomic():
                digest = NotificacaoInterna.objects.create(
                    empresa=empresa,
                    destinatario=request.user,
                    tipo=NotificacaoInterna.TipoNotificacao.DIGEST_EXECUTIVO,
                    titulo=f"Digest Executivo Diário - {hoje:%d/%m/%Y}",
                    mensagem=resumo_texto
                )
                HistoricoEvento.objects.create(
                    empresa=empresa,
                    tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB,
                    canal=HistoricoEvento.CanalComunicacao.INTERNO,
                    autor=request.user,
                    acao='DIGEST_GERADO',
                    payload={
                        'novas_solicitacoes': novas_rfq,
                        'divergencias_abertas': divergencias_abertas,
                        'contratos_vencendo_15d': contratos_vencendo,
                    }
                )
            messages.success(request, 'Resumo executivo registrado.')
            warning = send_notification_email(digest, request)
            if warning:
                messages.warning(request, warning)
            return redirect('central_notificacoes')

        form = NotificacaoInternaForm(request.POST, empresa=empresa)
        if not form.is_valid():
            return self.get(request, form=form)
        with transaction.atomic():
            aviso = form.save(commit=False)
            aviso.empresa = empresa
            aviso.criada_por = request.user
            if aviso.solicitacao_id and not SolicitacaoInteresse.objects.select_for_update().filter(
                pk=aviso.solicitacao_id, empresa=empresa, status__in=RESERVATION_STATES,
            ).first():
                form.add_error('solicitacao', 'O pedido precisa estar aprovado para ser vinculado.')
                return self.get(request, form=form)
            aviso.save()
            HistoricoEvento.objects.create(
                empresa=empresa,
                tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB,
                canal=HistoricoEvento.CanalComunicacao.INTERNO,
                autor=request.user,
                acao='COMUNICADO_INTERNO_PUBLICADO',
                solicitacao_vinculada=aviso.solicitacao,
                payload={'titulo': aviso.titulo, 'tipo': aviso.tipo}
            )
        messages.success(request, 'Comunicado publicado.')
        if aviso.tipo == NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL and aviso.destinatario_id:
            warning = send_notification_email(aviso, request)
            if warning:
                messages.warning(request, warning)
        return redirect('central_notificacoes')


# ==============================================================================
# 11. PILAR 3: AUTOMAÇÃO WHATSAPP ENTERPRISE (META CLOUD API / WEBHOOK)
# ==============================================================================
class WhatsAppWebhookAPIView(APIView):
    """
    Webhook Inbound (/api/webhooks/whatsapp/) para integração com Meta Cloud API.
    Responde automaticamente às 3 opções do menu de triagem sem sobrecarregar o dono:
    1 - Regras de Entrega e Região de Atendimento
    2 - Catálogo de Ativos Homologados
    3 - Link Pré-identificado para Manifestação de Interesse (RFQ)
    """
    permission_classes = [AllowAny]

    def get(self, request):
        # Validação oficial do Webhook Meta Cloud API (hub.verify_token & hub.challenge)
        mode = request.GET.get('hub.mode')
        challenge = request.GET.get('hub.challenge')
        if mode == 'subscribe' and challenge:
            return Response(int(challenge) if challenge.isdigit() else challenge, status=status.HTTP_200_OK)
        return Response({'status': 'webhook_whatsapp_ativo', 'opcoes': ['1', '2', '3']}, status=status.HTTP_200_OK)

    def post(self, request):
        subdominio = request.data.get('subdominio')
        empresa = (
            Empresa.objects.filter(subdominio__iexact=subdominio).first()
            if subdominio else Empresa.objects.filter(status_ativo=True).first()
        )
        if not empresa:
            return Response({'erro': 'Nenhuma locadora ativa encontrada.'}, status=status.HTTP_404_NOT_FOUND)

        parametros, _ = ParametrosLocacao.objects.get_or_create(empresa=empresa)
        telefone = request.data.get('from', '+5511999999999')
        nome_cliente = request.data.get('nome', 'Cliente')
        opcao = str(request.data.get('text', '')).strip()

        if opcao == '1':
            resposta = (
                f"[{empresa.razao_social}] Regras Logísticas: "
                f"Atendemos {parametros.regiao}. "
                f"Antecedência mínima: {parametros.dias_antecedencia_min} dia(s). "
                f"Janela estimada de frete: {parametros.prazo_frete_dias_uteis} dia(s) úteis."
            )
        elif opcao == '2':
            nomes_ativos = list(empresa.classes_ativos.values_list('nome_classe', flat=True))
            lista_str = ", ".join(nomes_ativos) if nomes_ativos else "Consulte nossa vitrine online"
            resposta = f"[{empresa.razao_social}] Catálogo de Ativos Disponíveis: {lista_str}."
        elif opcao == '3':
            token = uuid.uuid4().hex[:10]
            url_vitrine = request.build_absolute_uri(
                reverse('portal_vitrine', kwargs={'subdominio': empresa.subdominio})
            ) + f"?wpp={telefone}&nome={nome_cliente}&token={token}"
            resposta = (
                f"[{empresa.razao_social}] Acesse seu link pré-identificado para registrar sua "
                f"Manifestação de Interesse: {url_vitrine}"
            )
        else:
            resposta = (
                f"Olá {nome_cliente}! Bem-vindo ao atendimento automático da {empresa.razao_social}. "
                f"Escolha uma opção:\n"
                f"1 - Regras de Entrega e Região de Atendimento\n"
                f"2 - Consultar Catálogo de Ativos Disponíveis\n"
                f"3 - Enviar Manifestação de Interesse (Link de Cotação)"
            )

        HistoricoEvento.objects.create(
            empresa=empresa,
            tipo_origem=HistoricoEvento.TipoOrigem.WHATSAPP_BOT,
            canal=HistoricoEvento.CanalComunicacao.WHATSAPP,
            acao='WHATSAPP_TRIAGEM_RESPONDIDA',
            payload={'telefone': telefone, 'opcao_recebida': opcao, 'resposta_bot': resposta}
        )

        return Response({
            'empresa': empresa.razao_social,
            'telefone': telefone,
            'opcao_processada': opcao,
            'resposta_bot': resposta,
        }, status=status.HTTP_200_OK)
