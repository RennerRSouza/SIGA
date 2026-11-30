from mimetypes import guess_type

from django.contrib.auth.decorators import login_required
from django.http import FileResponse, Http404
from django.shortcuts import get_object_or_404
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_safe

from .models import ClasseAtivo, ItemInventario


def image_response(field):
    if not field:
        raise Http404
    content_type, _ = guess_type(field.name)
    if content_type not in {'image/png', 'image/jpeg', 'image/webp', 'image/gif'}:
        raise Http404
    try:
        return FileResponse(field.open('rb'), content_type=content_type)
    except FileNotFoundError as error:
        raise Http404 from error


@never_cache
@login_required
@require_safe
def protected_media(request, name):
    user = request.user
    if not user.empresa_id or not user.status_ativo or not user.empresa.status_ativo:
        raise Http404
    if name.startswith('contagens_fotos/'):
        item = ItemInventario.objects.filter(inventario__empresa_id=user.empresa_id, foto=name).first()
        return image_response(item.foto if item else None)
    if name.startswith('ativos_referencia/'):
        asset = ClasseAtivo.objects.filter(empresa_id=user.empresa_id, imagem_referencia=name).first()
        return image_response(asset.imagem_referencia if asset else None)
    raise Http404


@require_safe
def catalog_image(request, subdominio, pk):
    asset = get_object_or_404(
        ClasseAtivo, pk=pk, empresa__subdominio__iexact=subdominio, empresa__status_ativo=True,
    )
    return image_response(asset.imagem_referencia)
