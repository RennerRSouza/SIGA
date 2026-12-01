from django.utils import timezone

from .models import DispositivoMovel, TipoOperador, Usuario


def register_user_activity(user):
    now = timezone.now()
    if not user.ultima_atividade or user.ultima_atividade < now - timezone.timedelta(minutes=5):
        Usuario.objects.filter(pk=user.pk).update(ultima_atividade=now)


def web_access_denied(request):
    user = request.user
    if (
        user.tipo_operador != TipoOperador.GESTOR or not user.is_active
        or not user.status_ativo or not user.empresa_id or not user.empresa.status_ativo
    ):
        return True
    if user.bloqueado_por_inatividade():
        return True
    device_id = request.session.get('siga_dispositivo')
    if not device_id:
        return False
    device = DispositivoMovel.objects.filter(pk=device_id, empresa_id=user.empresa_id, usuario_responsavel=user).first()
    if (
        not device or device.status_autorizacao != DispositivoMovel.StatusAutorizacao.AUTORIZADO
        or device.bloqueado_por_inatividade(user, user.empresa)
    ):
        return True
    now = timezone.now()
    if device.ultima_atuacao < now - timezone.timedelta(minutes=5):
        DispositivoMovel.objects.filter(pk=device.pk).update(ultima_atuacao=now)
    return False
