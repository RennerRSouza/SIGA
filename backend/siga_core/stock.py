from collections import defaultdict
from datetime import timedelta

from django.db.models import Exists, OuterRef, Sum
from django.utils import timezone

from .models import Inventario, ItemInventario, ItemSolicitacaoInteresse, SolicitacaoInteresse


RESERVATION_STATES = (
    SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
    SolicitacaoInteresse.StatusEsteira.PROPOSTA_ENVIADA,
)


def reservations(company, *, exclude_order=None):
    approved = Inventario.objects.filter(
        solicitacao_id=OuterRef('solicitacao_id'), empresa=company,
        status_auditoria=Inventario.StatusAuditoria.APROVADO,
    )
    return ItemSolicitacaoInteresse.objects.filter(
        solicitacao__empresa=company, solicitacao__status__in=RESERVATION_STATES,
    ).exclude(solicitacao_id=exclude_order).annotate(
        delivered=Exists(approved.filter(etapa_locacao=Inventario.EtapaLocacao.ENTREGA)),
        returned=Exists(approved.filter(etapa_locacao=Inventario.EtapaLocacao.DEVOLUCAO)),
    ).filter(returned=False).select_related('solicitacao')


def calculate_stock(assets, start, end, *, company, exclude_order=None):
    """Peak concurrent reservations in the inclusive interval, and the next expected release."""
    assets = list(assets)
    today = timezone.localdate()
    changes = defaultdict(lambda: defaultdict(int))
    releases = defaultdict(set)
    reserved = reservations(company, exclude_order=exclude_order)
    orders = {}
    quantities = {}
    for item in reserved.select_related('solicitacao'):
        orders[item.solicitacao_id] = (item.solicitacao, item.delivered)
        quantities[item.solicitacao_id, item.classe_ativo_id] = item.quantidade_solicitada

    delivered = ItemInventario.objects.filter(
        inventario__empresa=company,
        inventario__solicitacao_id__in=orders,
        inventario__etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
        inventario__status_auditoria=Inventario.StatusAuditoria.APROVADO,
        classe_ativo__in=assets,
    ).values('inventario__solicitacao_id', 'classe_ativo_id').annotate(
        total=Sum('qtd_confirmada_humano'),
    )
    for item in delivered:
        key = (item['inventario__solicitacao_id'], item['classe_ativo_id'])
        quantities[key] = max(quantities.get(key, 0), item['total'])

    asset_ids = {asset.pk for asset in assets}
    for (order_id, asset_id), quantity in quantities.items():
        if asset_id not in asset_ids:
            continue
        order, was_delivered = orders[order_id]
        until = order.data_fim_evento
        overdue = until < today
        if overdue and not was_delivered:
            continue
        start_at = max(start, order.data_inicio_evento)
        stop_at = end if overdue else min(end, until)
        if start_at <= stop_at:
            changes[asset_id][start_at] += quantity
            if stop_at < end:
                changes[asset_id][stop_at + timedelta(days=1)] -= quantity
        if not overdue and until >= start:
            releases[asset_id].add(until + timedelta(days=1))

    availability = {}
    for asset in assets:
        running = peak = 0
        for _, delta in sorted(changes[asset.pk].items()):
            running += delta
            peak = max(peak, running)
        availability[asset.pk] = (
            None if asset.estoque_total is None else max(0, asset.estoque_total - peak),
            min(releases[asset.pk], default=None),
        )
    return availability


def annotate_stock(assets, company, start, end):
    availability = calculate_stock(assets, start, end, company=company)
    for asset in assets:
        asset.disponivel, asset.proxima_liberacao = availability[asset.pk]
