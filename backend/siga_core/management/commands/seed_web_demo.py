from datetime import timedelta
from uuid import NAMESPACE_URL, uuid5

from decouple import config
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from siga_core.models import ClasseAtivo, Empresa, Inventario, ItemInventario, TipoOperador, Usuario


class Command(BaseCommand):
    help = 'Cria dois ambientes fictícios para demonstrar a auditoria web.'

    @transaction.atomic
    def handle(self, *args, **options):
        passwords = [config(f'SIGA_DEMO_PASSWORD_{letter}', default='') for letter in ('A', 'B')]
        if any(len(password) < 12 for password in passwords) or passwords[0] == passwords[1]:
            raise CommandError('Configure duas senhas fictícias diferentes de pelo menos 12 caracteres.')

        for suffix, password in zip(('a', 'b'), passwords):
            slug = f'siga-web-demo-{suffix}'
            company, _ = Empresa.objects.get_or_create(
                schema_name=slug, subdominio=slug,
                defaults={'razao_social': f'Locadora Fictícia {suffix.upper()}'},
            )
            manager, _ = Usuario.objects.get_or_create(
                username=f'demo.gestor.{suffix}',
                defaults={'empresa': company, 'tipo_operador': TipoOperador.GESTOR},
            )
            if manager.empresa_id != company.pk or manager.is_staff or manager.is_superuser:
                raise CommandError('A conta de demonstração já está em uso.')
            try:
                validate_password(password, manager)
            except ValidationError as error:
                raise CommandError(f'Senha inválida em SIGA_DEMO_PASSWORD_{suffix.upper()}.') from error
            if not manager.check_password(password):
                manager.set_password(password)
                manager.save(update_fields=['password'])

            asset, _ = ClasseAtivo.objects.get_or_create(
                empresa=company, nome_classe='Gradil', defaults={'categoria': 'Estruturas'},
            )
            ClasseAtivo.objects.get_or_create(
                empresa=company, nome_classe='Mesa Bistrô',
                defaults={'codigo_yolo': 'mesa_bistro', 'categoria': 'Mobiliário'},
            )
            now = timezone.now()
            inventory, created = Inventario.objects.get_or_create(
                pk=uuid5(NAMESPACE_URL, f'{slug}/inventario'),
                empresa=company,
                defaults={
                    'usuario': manager,
                    'data_hora_inicio': now - timedelta(minutes=5),
                    'data_hora_fim': now,
                    'status_auditoria': Inventario.StatusAuditoria.DIVERGENTE,
                },
            )
            if created:
                ItemInventario.objects.create(
                    inventario=inventory, classe_ativo=asset,
                    qtd_detectada_ia=8, qtd_confirmada_humano=10,
                    justificativa='Duas peças localizadas durante a conferência.',
                )
        self.stdout.write(self.style.SUCCESS('Demonstração preparada.'))
