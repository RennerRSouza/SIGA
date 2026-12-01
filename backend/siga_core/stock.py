from collections import defaultdict
from datetime import timedelta

from django.db.models import Exists, OuterRef
from django.utils import timezone

from .models import Inventario, ItemSolicitacaoInteresse, SolicitacaoInteresse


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
    for item in reservations(company, exclude_order=exclude_order).filter(classe_ativo__in=assets):
        order = item.solicitacao
        until = order.data_fim_evento
        overdue = until < today
        if overdue and not item.delivered:
            continue
        start_at = max(start, order.data_inicio_evento)
        stop_at = end if overdue else min(end, until)
        if start_at <= stop_at:
            changes[item.classe_ativo_id][start_at] += item.quantidade_solicitada
            if stop_at < end:
                changes[item.classe_ativo_id][stop_at + timedelta(days=1)] -= item.quantidade_solicitada
        if not overdue and until >= start:
            releases[item.classe_ativo_id].add(until + timedelta(days=1))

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
