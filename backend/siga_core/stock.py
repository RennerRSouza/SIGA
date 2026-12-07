from collections import defaultdict
from datetime import timedelta

from django.db.models import Exists, OuterRef, Sum
from django.utils import timezone

from .models import Inventario, ItemInventario, ItemSolicitacaoInteresse, SolicitacaoInteresse


RESERVATION_STATES = (
    SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
    SolicitacaoInteresse.StatusEsteira.PROPOSTA_ENVIADA,
)


def order_field_balance(order):
    """Retorna {classe_ativo_id: saldo_ainda_em_campo} considerando entregas, devoluções parciais e perdas aprovadas."""
    delivered = {}
    for row in ItemInventario.objects.filter(
        inventario__solicitacao=order,
        inventario__empresa_id=order.empresa_id,
        inventario__etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
        inventario__status_auditoria=Inventario.StatusAuditoria.APROVADO,
    ).values('classe_ativo_id').annotate(total=Sum('qtd_confirmada_humano')):
        delivered[row['classe_ativo_id']] = row['total'] or 0

    if not delivered:
        return {}

    settled = {}
    for row in ItemInventario.objects.filter(
        inventario__solicitacao=order,
        inventario__empresa_id=order.empresa_id,
        inventario__etapa_locacao=Inventario.EtapaLocacao.DEVOLUCAO,
        inventario__status_auditoria=Inventario.StatusAuditoria.APROVADO,
    ).values('classe_ativo_id').annotate(
        devolvido=Sum('qtd_confirmada_humano'),
        perdido=Sum('qtd_perda'),
    ):
        settled[row['classe_ativo_id']] = (row['devolvido'] or 0) + (row['perdido'] or 0)

    pending = {}
    for cid, qtd in delivered.items():
        rest = max(0, qtd - settled.get(cid, 0))
        if rest > 0:
            pending[cid] = rest
    return pending


def reservations(company, *, exclude_order=None):
    approved = Inventario.objects.filter(
        solicitacao_id=OuterRef('solicitacao_id'), empresa=company,
        status_auditoria=Inventario.StatusAuditoria.APROVADO,
    )
    return ItemSolicitacaoInteresse.objects.filter(
        solicitacao__empresa=company, solicitacao__status__in=RESERVATION_STATES,
    ).exclude(solicitacao_id=exclude_order).annotate(
        delivered=Exists(approved.filter(etapa_locacao=Inventario.EtapaLocacao.ENTREGA)),
    ).select_related('solicitacao')


def _settled_by_order(company, order_ids, asset_ids=None):
    if not order_ids:
        return {}
    qs = ItemInventario.objects.filter(
        inventario__empresa=company,
        inventario__solicitacao_id__in=order_ids,
        inventario__etapa_locacao=Inventario.EtapaLocacao.DEVOLUCAO,
        inventario__status_auditoria=Inventario.StatusAuditoria.APROVADO,
    )
    if asset_ids is not None:
        qs = qs.filter(classe_ativo_id__in=asset_ids)
    settled = {}
    for row in qs.values('inventario__solicitacao_id', 'classe_ativo_id').annotate(
        devolvido=Sum('qtd_confirmada_humano'),
        perdido=Sum('qtd_perda'),
    ):
        key = (row['inventario__solicitacao_id'], row['classe_ativo_id'])
        settled[key] = (row['devolvido'] or 0) + (row['perdido'] or 0)
    return settled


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

    asset_ids = {asset.pk for asset in assets}
    delivered_rows = ItemInventario.objects.filter(
        inventario__empresa=company,
        inventario__solicitacao_id__in=orders,
        inventario__etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
        inventario__status_auditoria=Inventario.StatusAuditoria.APROVADO,
        classe_ativo__in=assets,
    ).values('inventario__solicitacao_id', 'classe_ativo_id').annotate(
        total=Sum('qtd_confirmada_humano'),
    )
    delivered_map = {}
    for item in delivered_rows:
        key = (item['inventario__solicitacao_id'], item['classe_ativo_id'])
        delivered_map[key] = item['total'] or 0
        quantities[key] = max(quantities.get(key, 0), delivered_map[key])

    settled_map = _settled_by_order(company, orders.keys(), asset_ids=asset_ids)

    for (order_id, asset_id), quantity in quantities.items():
        if asset_id not in asset_ids:
            continue
        order, was_delivered = orders[order_id]
        if was_delivered:
            base_delivered = delivered_map.get((order_id, asset_id), 0)
            quantity = max(0, base_delivered - settled_map.get((order_id, asset_id), 0))
            if quantity == 0:
                continue
        until = order.data_fim_evento
        overdue = until < today
        if overdue and not was_delivered:
            continue
        effective_start = min(today, order.data_inicio_evento) if was_delivered else order.data_inicio_evento
        start_at = max(start, effective_start)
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


def physical_stock(assets, *, company):
    """Separa saldo físico atual, unidades em campo (entregues e ainda não devolvidas/perdidas) e atraso de retirada."""
    assets = list(assets)
    today = timezone.localdate()
    asset_ids = {asset.pk for asset in assets}
    open_orders = {}
    for item in reservations(company).select_related('solicitacao'):
        if item.delivered:
            open_orders[item.solicitacao_id] = item.solicitacao

    em_campo = defaultdict(int)
    atrasado = defaultdict(int)
    if open_orders and asset_ids:
        settled_map = _settled_by_order(company, open_orders.keys(), asset_ids=asset_ids)
        delivered_rows = ItemInventario.objects.filter(
            inventario__empresa=company,
            inventario__solicitacao_id__in=open_orders,
            inventario__etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
            inventario__status_auditoria=Inventario.StatusAuditoria.APROVADO,
            classe_ativo_id__in=asset_ids,
        ).values('inventario__solicitacao_id', 'classe_ativo_id').annotate(
            total=Sum('qtd_confirmada_humano'),
        )
        for row in delivered_rows:
            oid = row['inventario__solicitacao_id']
            cid = row['classe_ativo_id']
            rest = max(0, (row['total'] or 0) - settled_map.get((oid, cid), 0))
            if rest <= 0:
                continue
            em_campo[cid] += rest
            if open_orders[oid].data_fim_evento < today:
                atrasado[cid] += rest

    result = {}
    for asset in assets:
        in_field = em_campo[asset.pk]
        overdue_qty = atrasado[asset.pk]
        saldo = None if asset.estoque_total is None else max(0, asset.estoque_total - in_field)
        result[asset.pk] = {
            'em_campo': in_field,
            'atrasado': overdue_qty,
            'saldo_fisico': saldo,
        }
    return result


def annotate_stock(assets, company, start, end):
    assets = list(assets)
    availability = calculate_stock(assets, start, end, company=company)
    physical = physical_stock(assets, company=company)
    for asset in assets:
        asset.disponivel, asset.proxima_liberacao = availability[asset.pk]
        asset.em_campo = physical[asset.pk]['em_campo']
        asset.atrasado = physical[asset.pk]['atrasado']
        asset.saldo_fisico = physical[asset.pk]['saldo_fisico']
