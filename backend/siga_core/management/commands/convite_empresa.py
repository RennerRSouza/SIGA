from urllib.parse import urlsplit

from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.core.validators import validate_email
from django.urls import reverse
from django.utils import timezone

from siga_core.models import ConviteGestor


class Command(BaseCommand):
    help = 'Emite ou revoga um convite para cadastrar uma empresa e seu primeiro gestor.'

    def add_arguments(self, parser):
        action = parser.add_mutually_exclusive_group(required=True)
        action.add_argument('--email')
        action.add_argument('--revogar', type=int)
        parser.add_argument('--url-base')

    def handle(self, *args, **options):
        if options['revogar'] is not None:
            if not ConviteGestor.objects.filter(
                pk=options['revogar'], empresa__isnull=True, usado_em__isnull=True, revogado_em__isnull=True,
            ).update(revogado_em=timezone.now()):
                raise CommandError('Convite ativo para nova empresa não encontrado.')
            self.stdout.write('Convite revogado.')
            return
        base = options['url_base'] or ''
        parsed = urlsplit(base)
        if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.query or parsed.fragment or parsed.path not in ('', '/'):
            raise CommandError('Informe a URL HTTPS do SIGA com --url-base.')
        try:
            validate_email(options['email'])
        except ValidationError as error:
            raise CommandError('Informe um e-mail válido.') from error
        invite, token = ConviteGestor.emitir(options['email'])
        self.stdout.write(f'Convite {invite.pk}: {base.rstrip("/")}{reverse("aceitar_convite_gestor", args=[token])}')
