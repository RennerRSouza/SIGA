import json
import re
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from django.conf import settings
from django.http import HttpRequest

from .models import HistoricoEvento


def send_resend(payload, idempotency_key):
    message = Request(
        'https://api.resend.com/emails',
        data=json.dumps(payload).encode(),
        headers={
            'Authorization': f'Bearer {settings.RESEND_API_KEY}',
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotency_key,
            'User-Agent': 'SIGA/1.0',
        },
        method='POST',
    )
    try:
        with urlopen(message, timeout=6) as response:
            data = json.load(response)
    except HTTPError as error:
        error.close()
        return None, {'http_status': error.code}
    except OSError:
        return None, {'motivo': 'falha_conexao'}
    except ValueError:
        return None, {'motivo': 'resposta_invalida'}
    provider_id = data.get('id') if isinstance(data, dict) else None
    if not isinstance(provider_id, str) or not provider_id:
        return None, {'motivo': 'resposta_invalida'}
    return provider_id, {'id_provedor': provider_id}


def record_preview(*, empresa, actor, order, channel, recipient, subject, body):
    HistoricoEvento.objects.create(
        empresa=empresa, autor=actor, solicitacao_vinculada=order,
        tipo_origem=HistoricoEvento.TipoOrigem.SISTEMA_WEB, canal=channel,
        acao='NOTIFICACAO_SIMULADA',
        payload={'destinatario': recipient, 'assunto': subject, 'mensagem': body},
    )


def send_notification_email(notification, request: HttpRequest):
    recipient = notification.destinatario
    if not recipient or not recipient.email:
        return 'O destinatário está sem e-mail cadastrado.'
    if not settings.NOTIFICATION_PREVIEW and not (settings.RESEND_API_KEY and settings.SIGA_EMAIL_FROM):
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

    if settings.NOTIFICATION_PREVIEW:
        record_preview(
            empresa=notification.empresa, actor=request.user, order=notification.solicitacao,
            channel=HistoricoEvento.CanalComunicacao.EMAIL, recipient=recipient.email,
            subject=notification.titulo, body=body,
        )
        return ''

    provider_id, details = send_resend(
        {
            'from': settings.SIGA_EMAIL_FROM,
            'to': [recipient.email],
            'subject': notification.titulo,
            'text': body,
        },
        f'siga-notificacao-{notification.pk}',
    )
    if not provider_id:
        action = 'EMAIL_FALHA'
        warning = 'O provedor de e-mail não confirmou o envio.'
    else:
        action = 'EMAIL_ACEITO_PELO_PROVEDOR'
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
            None,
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
        if settings.NOTIFICATION_PREVIEW:
            email = channel == HistoricoEvento.CanalComunicacao.EMAIL
            record_preview(
                empresa=order.empresa, actor=actor, order=order, channel=channel,
                recipient=payload['to'][0] if email else payload['to'],
                subject=subject,
                body=payload['text'] if email else f'Pedido {str(order.pk)[:8]}: {order.get_status_logistica_display()}',
            )
            continue
        action = 'ATUALIZACAO_CLIENTE_NAO_CONFIGURADA'
        details = {}
        idempotency_key = f'siga-pedido-{order.pk}-{order.status_logistica}'
        if token and channel == HistoricoEvento.CanalComunicacao.EMAIL:
            provider_id, details = send_resend(payload, idempotency_key)
            action = 'ATUALIZACAO_CLIENTE_ACEITA' if provider_id else 'ATUALIZACAO_CLIENTE_FALHOU'
        elif token:
            message = Request(
                endpoint, data=json.dumps(payload).encode(), method='POST',
                headers={
                    'Authorization': f'Bearer {token}', 'Content-Type': 'application/json',
                    'Idempotency-Key': idempotency_key,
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
            acao=action, payload={'status': order.status_logistica, **details},
        )
