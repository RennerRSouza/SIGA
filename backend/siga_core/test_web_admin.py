from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from django.core.files.base import ContentFile
from django.core.management import call_command
from django.test import Client, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from .models import ClasseAtivo, Empresa, Inventario, ItemInventario, LogAuditoria, Usuario


@override_settings(PASSWORD_HASHERS=['django.contrib.auth.hashers.MD5PasswordHasher'])
class WebAdminFlowTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        with patch.dict('os.environ', {
            'SIGA_DEMO_PASSWORD_A': 'test-example-F9z2kp',
            'SIGA_DEMO_PASSWORD_B': 'test-example-R7m3hv',
        }):
            call_command('seed_web_demo')
            call_command('seed_web_demo')
        cls.manager = Usuario.objects.get(username='demo.gestor.a')
        cls.other_manager = Usuario.objects.get(username='demo.gestor.b')
        cls.operator = Usuario.objects.create_user(username='operador-teste', empresa=cls.manager.empresa)
        cls.inventory = Inventario.objects.get(usuario=cls.manager)
        cls.audit_url = reverse('inventario_auditar', args=[cls.inventory.pk])

    def test_filters_apply_within_the_company(self):
        self.assertEqual(Empresa.objects.count(), 2)
        self.assertEqual(Inventario.objects.count(), 2)
        self.assertEqual(ItemInventario.objects.count(), 2)
        self.client.force_login(self.manager)
        url = reverse('inventario_list')
        for query in (
            {'q': 'Gradil'},
            {'q': str(self.inventory.pk)[:8]},
            {'inicio': timezone.localdate().isoformat(), 'fim': timezone.localdate().isoformat()},
        ):
            response = self.client.get(url, query)
            self.assertEqual(list(response.context['inventarios']), [self.inventory])
        self.assertFalse(self.client.get(url, {'q': self.other_manager.username}).context['inventarios'])
        self.assertFalse(self.client.get(url, {'fim': '2000-01-01'}).context['inventarios'])

    def test_audit_requires_manager_and_is_final(self):
        self.client.force_login(self.operator)
        self.assertNotContains(self.client.get(self.audit_url), 'Emissão de Parecer')
        self.assertEqual(self.client.post(self.audit_url, {'acao': 'APROVAR', 'parecer': 'Conferido'}).status_code, 403)
        self.assertEqual(self.client.post(reverse('regras_config')).status_code, 403)

        self.client.force_login(self.other_manager)
        self.assertEqual(self.client.get(self.audit_url).status_code, 404)
        self.assertEqual(self.client.post(self.audit_url, {'acao': 'APROVAR', 'parecer': 'Conferido'}).status_code, 404)

        self.client.force_login(self.manager)
        self.client.post(self.audit_url, {'acao': 'INVALIDA', 'parecer': 'Conferido'})
        self.assertFalse(LogAuditoria.objects.filter(inventario=self.inventory).exists())
        self.client.post(self.audit_url, {'acao': 'APROVAR', 'parecer': 'Conferido'})
        self.client.post(self.audit_url, {'acao': 'REJEITAR', 'parecer': 'Tentativa repetida'})
        self.inventory.refresh_from_db()
        self.assertEqual(self.inventory.status_auditoria, Inventario.StatusAuditoria.APROVADO)
        self.assertEqual(LogAuditoria.objects.get(inventario=self.inventory).parecer, 'Conferido')

        client = Client(enforce_csrf_checks=True)
        client.force_login(self.manager)
        self.assertEqual(client.post(self.audit_url, {'acao': 'APROVAR', 'parecer': 'Conferido'}).status_code, 403)

    def test_catalog_validates_duplicate_name_within_each_company(self):
        self.client.force_login(self.manager)
        response = self.client.post(reverse('ativo_novo'), {
            'nome_classe': 'gradil', 'limite_minimo_itens': 1, 'limite_maximo_itens': 10,
        })
        self.assertFormError(response.context['form'], 'nome_classe', 'Já existe um ativo com esse nome no catálogo.')
        response = self.client.post(reverse('ativo_novo'), {
            'nome_classe': 'Mesa', 'limite_minimo_itens': 1, 'limite_maximo_itens': 10,
        })
        self.assertRedirects(response, reverse('ativo_list'))
        self.assertTrue(ClasseAtivo.objects.filter(empresa=self.manager.empresa, nome_classe='Mesa').exists())

    def test_media_cannot_be_read_outside_the_company(self):
        with TemporaryDirectory() as media_root, self.settings(MEDIA_ROOT=media_root):
            item = self.inventory.itens.get()
            item.foto.save('inventario.png', ContentFile(b'test image content'))
            self.assertEqual(Client().get(item.foto.url).status_code, 302)
            self.client.force_login(self.manager)
            self.assertContains(self.client.get(self.audit_url), item.foto.url)
            response = self.client.get(item.foto.url)
            self.assertEqual(response.status_code, 200)
            response.close()
            self.client.force_login(self.other_manager)
            self.assertEqual(self.client.get(item.foto.url).status_code, 404)

            asset = item.classe_ativo
            asset.imagem_referencia.save('catalogo.png', ContentFile(b'test image content'))
            public = Client().get(reverse('portal_ativo_imagem', args=[self.manager.empresa.subdominio, asset.pk]))
            self.assertEqual(public.status_code, 200)
            public.close()
            self.assertEqual(Client().get(
                reverse('portal_ativo_imagem', args=[self.other_manager.empresa.subdominio, asset.pk]),
            ).status_code, 404)

    def test_sync_retries_preserve_completed_inventory(self):
        client = APIClient()
        client.force_authenticate(self.manager)
        now = timezone.now().isoformat()
        data = {
            'id': str(uuid4()), 'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{'classe_codigo': 'gradil', 'qtd_detectada_ia': 4, 'qtd_confirmada_humano': 4}],
        }
        url = reverse('api_sincronizar')
        self.assertEqual(client.post(url, data, format='json').status_code, 201)
        inventory = Inventario.objects.get(pk=data['id'])
        inventory.status_auditoria = Inventario.StatusAuditoria.APROVADO
        inventory.save(update_fields=['status_auditoria'])
        retry = client.post(url, data, format='json')
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.data['status'], Inventario.StatusAuditoria.APROVADO)
        self.assertEqual(inventory.itens.count(), 1)
        self.assertTrue(ClasseAtivo.objects.filter(empresa=self.other_manager.empresa, codigo_yolo='gradil').exists())
        client.force_authenticate(self.other_manager)
        self.assertEqual(client.post(url, data, format='json').status_code, 404)
        inventory.refresh_from_db()
        self.assertEqual(inventory.empresa_id, self.manager.empresa_id)
