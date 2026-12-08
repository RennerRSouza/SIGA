from collections import defaultdict
from datetime import timedelta

from django.db.models import Exists, OuterRef, Q, Sum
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


def reservations(company, *, exclude_order=None, asset_ids=None):
    approved = Inventario.objects.filter(
        solicitacao_id=OuterRef('solicitacao_id'), empresa=company,
        status_auditoria=Inventario.StatusAuditoria.APROVADO,
    )
    qs = ItemSolicitacaoInteresse.objects.filter(
        solicitacao__empresa=company, solicitacao__status__in=RESERVATION_STATES,
    ).exclude(solicitacao_id=exclude_order)
    if asset_ids is not None:
        qs = qs.filter(classe_ativo_id__in=asset_ids)
    return qs.annotate(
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


def _delivered_by_order(company, asset_ids, *, exclude_order=None):
    if not asset_ids:
        return {}, {}
    qs = ItemInventario.objects.filter(
        inventario__empresa=company,
        inventario__solicitacao__empresa=company,
        inventario__solicitacao__status__in=RESERVATION_STATES,
        inventario__etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
        inventario__status_auditoria=Inventario.StatusAuditoria.APROVADO,
        classe_ativo_id__in=asset_ids,
    ).exclude(inventario__solicitacao_id=exclude_order)
    delivered_map = {}
    order_dates = {}
    for row in qs.values(
        'inventario__solicitacao_id',
        'classe_ativo_id',
        'inventario__solicitacao__data_inicio_evento',
        'inventario__solicitacao__data_fim_evento',
    ).annotate(total=Sum('qtd_confirmada_humano')):
        oid = row['inventario__solicitacao_id']
        cid = row['classe_ativo_id']
        delivered_map[(oid, cid)] = row['total'] or 0
        order_dates[oid] = (
            row['inventario__solicitacao__data_inicio_evento'],
            row['inventario__solicitacao__data_fim_evento'],
        )
    return delivered_map, order_dates


def calculate_stock(assets, start, end, *, company, exclude_order=None):
    """Peak concurrent reservations in the inclusive interval, and the next expected release."""
    assets = list(assets)
    if not assets:
        return {}
    today = timezone.localdate()
    asset_ids = {asset.pk for asset in assets}
    changes = defaultdict(lambda: defaultdict(int))
    releases = defaultdict(set)

    # Filtra no SQL apenas reservas das classes consultadas (descartando nao-entregues fora da janela/vencidas)
    reserved_rows = reservations(
        company, exclude_order=exclude_order, asset_ids=asset_ids,
    ).filter(
        Q(delivered=True)
        | Q(solicitacao__data_fim_evento__gte=today, solicitacao__data_inicio_evento__lte=end)
    ).values(
        'solicitacao_id',
        'classe_ativo_id',
        'quantidade_solicitada',
        'solicitacao__data_inicio_evento',
        'solicitacao__data_fim_evento',
        'delivered',
    )

    orders = {}
    quantities = {}
    for row in reserved_rows:
        oid = row['solicitacao_id']
        orders[oid] = (
            row['solicitacao__data_inicio_evento'],
            row['solicitacao__data_fim_evento'],
            row['delivered'],
        )
        key = (oid, row['classe_ativo_id'])
        quantities[key] = quantities.get(key, 0) + row['quantidade_solicitada']

    delivered_map, delivered_order_dates = _delivered_by_order(
        company, asset_ids, exclude_order=exclude_order,
    )
    for (oid, cid), qtd_entregue in delivered_map.items():
        if oid not in orders:
            d_ini, d_fim = delivered_order_dates[oid]
            orders[oid] = (d_ini, d_fim, True)
        key = (oid, cid)
        quantities[key] = max(quantities.get(key, 0), qtd_entregue)

    settled_map = _settled_by_order(company, delivered_order_dates.keys(), asset_ids=asset_ids)

    for (order_id, asset_id), quantity in quantities.items():
        order_start, until, was_delivered = orders[order_id]
        if was_delivered:
            base_delivered = delivered_map.get((order_id, asset_id), 0)
            quantity = max(0, base_delivered - settled_map.get((order_id, asset_id), 0))
            if quantity == 0:
                continue
        overdue = until < today
        if overdue and not was_delivered:
            continue
        effective_start = min(today, order_start) if was_delivered else order_start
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
    if not assets:
        return {}
    today = timezone.localdate()
    asset_ids = {asset.pk for asset in assets}
    delivered_map, delivered_order_dates = _delivered_by_order(company, asset_ids)
    settled_map = _settled_by_order(company, delivered_order_dates.keys(), asset_ids=asset_ids)

    em_campo = defaultdict(int)
    atrasado = defaultdict(int)
    for (oid, cid), qtd_entregue in delivered_map.items():
        rest = max(0, qtd_entregue - settled_map.get((oid, cid), 0))
        if rest <= 0:
            continue
        em_campo[cid] += rest
        _, until = delivered_order_dates[oid]
        if until < today:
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
