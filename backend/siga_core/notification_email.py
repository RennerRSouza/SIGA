import json
import re
from urllib.error import URLError
from urllib.request import Request, urlopen

from django.conf import settings
from django.http import HttpRequest

from .models import HistoricoEvento


def send_notification_email(notification, request: HttpRequest):
    recipient = notification.destinatario
    if not recipient or not recipient.email:
        return 'O destinatário está sem e-mail cadastrado.'
    if not settings.RESEND_API_KEY or not settings.SIGA_EMAIL_FROM:
        return 'O serviço de e-mail ainda não está configurado.'

    body = notification.mensagem
    if notification.solicitacao:
        order = notification.solicitacao
        items = ', '.join(str(item) for item in order.itens.select_related('classe_ativo'))
        body += (
            f'\n\nPedido {str(order.pk)[:8]} · {order.nome_solicitante}'
            f'\nPeríodo: {order.data_inicio_evento:%d/%m/%Y} a {order.data_fim_evento:%d/%m/%Y}'
            f'\nEndereço: {order.endereco_evento}, CEP {order.cep_evento}'
            f'\nItens: {items}'
        )
    body += f"\n\n{request.build_absolute_uri('/notificacoes/')}"

    message = Request(
        'https://api.resend.com/emails',
        data=json.dumps({
            'from': settings.SIGA_EMAIL_FROM,
            'to': [recipient.email],
            'subject': notification.titulo,
            'text': body,
        }).encode(),
        headers={
            'Authorization': f'Bearer {settings.RESEND_API_KEY}',
            'Content-Type': 'application/json',
            'Idempotency-Key': f'siga-notificacao-{notification.pk}',
        },
        method='POST',
    )
    try:
        with urlopen(message, timeout=6) as response:
            provider_id = json.load(response)['id']
    except (URLError, OSError, ValueError, KeyError):
        action = 'EMAIL_FALHA'
        details = {}
        warning = 'O provedor de e-mail não confirmou o envio.'
    else:
        action = 'EMAIL_ACEITO_PELO_PROVEDOR'
        details = {'id_provedor': provider_id}
        warning = ''
    HistoricoEvento.objects.create(
        empresa=notification.empresa,
        tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB,
        canal=HistoricoEvento.CanalComunicacao.EMAIL,
        autor=request.user,
        solicitacao_vinculada=notification.solicitacao,
        acao=action,
        payload={'notificacao': str(notification.pk), **details},
    )
    return warning


def send_customer_update(order, actor):
    """Send only through the channels selected by the customer."""
    subject = f'Pedido {str(order.pk)[:8]} · {order.get_status_logistica_display()}'
    integrations = []
    if order.aceita_atualizacoes_email:
        integrations.append((
            HistoricoEvento.CanalComunicacao.EMAIL,
            'https://api.resend.com/emails',
            settings.RESEND_API_KEY if settings.SIGA_EMAIL_FROM else '',
            {
                'from': settings.SIGA_EMAIL_FROM, 'to': [order.email_solicitante],
                'subject': subject, 'text': f'{subject}\nLocadora: {order.empresa.razao_social}',
            },
        ))
    if order.aceita_atualizacoes_whatsapp:
        phone = re.sub(r'\D', '', order.telefone_whatsapp)
        if len(phone) in {10, 11}:
            phone = '55' + phone
        phone_id = settings.SIGA_WHATSAPP_PHONE_ID
        version = settings.SIGA_WHATSAPP_API_VERSION
        template = settings.SIGA_WHATSAPP_STATUS_TEMPLATE
        configured = re.fullmatch(r'v\d+\.\d+', version) and phone_id.isdigit() and template
        integrations.append((
            HistoricoEvento.CanalComunicacao.WHATSAPP,
            f'https://graph.facebook.com/{version}/{phone_id}/messages',
            settings.SIGA_WHATSAPP_TOKEN if configured else '',
            {
                'messaging_product': 'whatsapp', 'to': phone, 'type': 'template',
                'template': {
                    'name': template, 'language': {'code': 'pt_BR'},
                    'components': [{'type': 'body', 'parameters': [
                        {'type': 'text', 'text': value}
                        for value in (str(order.pk)[:8], order.get_status_logistica_display())
                    ]}],
                },
            },
        ))
    for channel, endpoint, token, payload in integrations:
        action = 'ATUALIZACAO_CLIENTE_NAO_CONFIGURADA'
        if token:
            message = Request(
                endpoint, data=json.dumps(payload).encode(), method='POST',
                headers={
                    'Authorization': f'Bearer {token}', 'Content-Type': 'application/json',
                    'Idempotency-Key': f'siga-pedido-{order.pk}-{order.status_logistica}',
                },
            )
            try:
                with urlopen(message, timeout=6):
                    pass
            except OSError:
                action = 'ATUALIZACAO_CLIENTE_FALHOU'
            else:
                action = 'ATUALIZACAO_CLIENTE_ACEITA'
        HistoricoEvento.objects.create(
            empresa=order.empresa, autor=actor, solicitacao_vinculada=order,
            tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB, canal=channel,
            acao=action, payload={'status': order.status_logistica},
        )
