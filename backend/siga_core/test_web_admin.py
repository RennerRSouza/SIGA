from base64 import b64encode
from io import BytesIO
import json
from tempfile import TemporaryDirectory
from datetime import time, timedelta
from unittest.mock import patch
from unittest import skipUnless
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from urllib.error import HTTPError
from uuid import uuid4

from django.core.files.base import ContentFile
from django.core.management import call_command
from django.db import close_old_connections, connection
from django.test import Client, RequestFactory, TestCase, TransactionTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from PIL import Image

from .models import (
    ClasseAtivo, DispositivoMovel, Empresa, HistoricoEvento, Inventario, ItemInventario, ItemSolicitacaoInteresse,
    ConviteGestor, LogAuditoria, NotificacaoInterna, RegraOperacionalMobile, SolicitacaoInteresse, Usuario,
)
from .forms import RegraOperacionalForm
from .notification_email import send_customer_update, send_notification_email
from .stock import calculate_stock
from .views import mobile_policy


@skipUnless(connection.vendor == 'postgresql', 'Teste de bloqueio de linhas do PostgreSQL')
class ConcurrentAcceptanceTests(TransactionTestCase):
    def test_only_one_operator_claims_open_task(self):
        company = Empresa.objects.create(razao_social='Concorrência', schema_name='race', subdominio='race')
        operators = [Usuario.objects.create_user(username=f'campo-{i}', empresa=company) for i in range(2)]
        task = NotificacaoInterna.objects.create(
            empresa=company, tipo=NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL,
        )
        url = reverse('api_tarefa_aceitar', args=[task.pk])
        ready = Barrier(2, timeout=10)

        def accept(operator):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(operator)
                ready.wait()
                return client.post(url).status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertEqual(sorted(executor.map(accept, operators)), [200, 409])
        task.refresh_from_db()
        event = HistoricoEvento.objects.get(acao='TAREFA_ACEITA')
        self.assertEqual(event.autor_id, task.aceita_por_id)

    def test_only_one_registration_consumes_an_invite(self):
        company = Empresa.objects.create(razao_social='Convites', schema_name='invite', subdominio='invite')
        _, token = ConviteGestor.emitir('gestor@example.test', empresa=company)
        url = reverse('aceitar_convite_gestor', args=[token])
        ready = Barrier(2, timeout=10)

        def accept(index):
            close_old_connections()
            try:
                ready.wait()
                return Client().post(url, {
                    'username': f'convidado-{index}', 'first_name': 'Pessoa', 'last_name': 'Teste',
                    'password1': 'Independent-race-306', 'password2': 'Independent-race-306',
                }).status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertEqual(sorted(executor.map(accept, range(2))), [302, 404])
        self.assertEqual(Usuario.objects.filter(empresa=company, email='gestor@example.test').count(), 1)

    def test_only_one_order_wins_last_stock_reservation(self):
        company = Empresa.objects.create(razao_social='Reserva Race', schema_name='race_stock', subdominio='race-stock')
        managers = [
            Usuario.objects.create_user(username=f'gestor-res-{i}', empresa=company, tipo_operador='GESTOR')
            for i in range(2)
        ]
        asset = ClasseAtivo.objects.create(empresa=company, nome_classe='Gradil', codigo_yolo='gradil', estoque_total=10)
        today = timezone.localdate()
        orders = []
        for i in range(2):
            order = SolicitacaoInteresse.objects.create(
                empresa=company, nome_solicitante=f'Cliente {i}',
                data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
                status=SolicitacaoInteresse.StatusEsteira.RECEBIDO,
            )
            ItemSolicitacaoInteresse.objects.create(solicitacao=order, classe_ativo=asset, quantidade_solicitada=8)
            orders.append(order)
        ready = Barrier(2, timeout=10)

        def approve(pair):
            manager, order = pair
            close_old_connections()
            try:
                client = Client()
                client.force_login(manager)
                ready.wait()
                return client.post(reverse('solicitacao_status', args=[order.pk]), {
                    'status': SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
                    'parecer_logistica': 'Aprovacao concorrente',
                }).status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            list(executor.map(approve, zip(managers, orders)))
        approved = SolicitacaoInteresse.objects.filter(
            empresa=company, status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        ).count()
        self.assertEqual(approved, 1)

    def test_only_one_manager_audits_same_inventory(self):
        company = Empresa.objects.create(razao_social='Auditoria Race', schema_name='race_audit', subdominio='race-audit')
        managers = [
            Usuario.objects.create_user(username=f'gestor-aud-{i}', empresa=company, tipo_operador='GESTOR')
            for i in range(2)
        ]
        operator = Usuario.objects.create_user(username='op-aud', empresa=company)
        asset = ClasseAtivo.objects.create(empresa=company, nome_classe='Gradil', codigo_yolo='gradil', estoque_total=20)
        today = timezone.localdate()
        order = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Evento Race',
            data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order, classe_ativo=asset, quantidade_solicitada=5)
        now = timezone.now()
        inv = Inventario.objects.create(
            empresa=company, usuario=operator, data_hora_inicio=now, data_hora_fim=now,
        )
        ItemInventario.objects.create(inventario=inv, classe_ativo=asset, qtd_detectada_ia=5, qtd_confirmada_humano=5)
        url = reverse('inventario_auditar', args=[inv.pk])
        ready = Barrier(2, timeout=10)

        def decide(manager):
            close_old_connections()
            try:
                client = Client()
                client.force_login(manager)
                ready.wait()
                return client.post(url, {
                    'acao': 'APROVAR', 'parecer': f'Decisao de {manager.username}',
                    'solicitacao': order.pk, 'etapa_locacao': 'ENTREGA',
                }).status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            list(executor.map(decide, managers))
        inv.refresh_from_db()
        self.assertEqual(inv.status_auditoria, Inventario.StatusAuditoria.APROVADO)
        self.assertEqual(LogAuditoria.objects.filter(inventario=inv).count(), 1)
        self.assertEqual(
            HistoricoEvento.objects.filter(solicitacao_vinculada=order, acao='ETAPA_LOGISTICA_CONCLUIDA').count(), 1,
        )

    def test_concurrent_sync_same_uuid_creates_single_inventory(self):
        company = Empresa.objects.create(razao_social='Sync Race', schema_name='race_sync', subdominio='race-sync')
        operator = Usuario.objects.create_user(username='op-sync-race', empresa=company)
        asset = ClasseAtivo.objects.create(empresa=company, nome_classe='Gradil', codigo_yolo='gradil', estoque_total=20)
        inv_id = str(uuid4())
        now = timezone.now().isoformat()
        payload = {
            'id': inv_id, 'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{'classe_codigo': asset.codigo_yolo, 'qtd_detectada_ia': 4, 'qtd_confirmada_humano': 4}],
        }
        url = reverse('api_sincronizar')
        ready = Barrier(2, timeout=10)

        def submit(_):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(operator)
                ready.wait()
                return client.post(url, payload, format='json').status_code
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            statuses = list(executor.map(submit, range(2)))
        self.assertEqual(statuses, [201, 201])
        self.assertEqual(Inventario.objects.filter(pk=inv_id).count(), 1)
        self.assertEqual(ItemInventario.objects.filter(inventario_id=inv_id).count(), 1)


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
        self.assertEqual(self.client.get(self.audit_url).status_code, 403)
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

    def test_only_managers_enter_the_web_panel(self):
        password = 'operador-local-teste-9'
        self.operator.set_password(password)
        self.operator.save(update_fields=['password'])
        response = self.client.post(reverse('login'), {
            'username': self.operator.username,
            'password': password,
            'device_uuid': 'WEB-OPERATOR',
        })
        self.assertContains(response, 'O painel web é exclusivo para gestores')
        self.assertNotIn('_auth_user_id', self.client.session)
        self.assertFalse(DispositivoMovel.objects.filter(uuid_dispositivo='WEB-OPERATOR').exists())
        self.client.force_login(self.operator)
        for route in ('dashboard', 'inventario_list', 'ativo_list', 'usuario_list', 'regras_config',
                      'dispositivo_list', 'solicitacao_list', 'central_notificacoes'):
            with self.subTest(route=route):
                self.assertEqual(self.client.get(reverse(route)).status_code, 403)
        self.assertEqual(self.client.get(reverse('portal_vitrine', args=['siga-web-demo-a'])).status_code, 200)
        api = APIClient()
        api.force_authenticate(self.operator)
        self.assertEqual(api.get(reverse('api_regras')).status_code, 200)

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

    def test_ai_catalog_preserves_class_codes_and_excludes_manual_assets(self):
        self.client.force_login(self.manager)
        url = reverse('ativo_novo')
        self.assertContains(self.client.get(url), 'efficientdet_lite2_61')
        form = {'limite_minimo_itens': 1, 'limite_maximo_itens': 10}
        self.assertRedirects(self.client.post(url, {
            **form, 'nome_classe': 'Cadeira branca', 'codigo_yolo': 'efficientdet_lite2_61',
        }), reverse('ativo_list'))
        self.assertRedirects(self.client.post(url, {
            **form, 'nome_classe': 'Prateleira', 'somente_manual': 'on', 'codigo_yolo': 'efficientdet_lite2_61',
        }), reverse('ativo_list'))
        manual = ClasseAtivo.objects.get(empresa=self.manager.empresa, nome_classe='Prateleira')
        self.assertEqual(manual.codigo_yolo, '')
        api = APIClient()
        api.force_authenticate(self.manager)
        payload = api.get(reverse('api_catalogo')).data
        self.assertIn('efficientdet_lite2_61', {item['codigo_yolo'] for item in payload})
        self.assertNotIn('Prateleira', {item['nome_classe'] for item in payload})

    def test_media_cannot_be_read_outside_the_company(self):
        with TemporaryDirectory() as media_root, self.settings(MEDIA_ROOT=media_root):
            item = self.inventory.itens.get()
            item.foto.save('inventario.png', ContentFile(b'test image content'))
            self.assertEqual(Client().get(item.foto.url).status_code, 302)
            self.client.force_login(self.manager)
            self.assertContains(self.client.get(self.audit_url), item.foto.url)
            response = self.client.get(item.foto.url)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(b''.join(response.streaming_content), b'test image content')
            self.client.force_login(self.other_manager)
            self.assertEqual(self.client.get(item.foto.url).status_code, 404)

            asset = item.classe_ativo
            asset.imagem_referencia.save('catalogo.png', ContentFile(b'test image content'))
            public = Client().get(reverse('portal_ativo_imagem', args=[self.manager.empresa.subdominio, asset.pk]))
            self.assertEqual(public.status_code, 200)
            self.assertEqual(b''.join(public.streaming_content), b'test image content')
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
        snapshot = inventory.regra_snapshot
        self.assertIn('versao', snapshot)
        status_url = reverse('api_inventario_status', args=[inventory.pk])
        result = client.get(status_url)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data['id'], data['id'])
        self.assertTrue(result.data['recebido'])
        self.assertTrue(result.data['pode_revogar'])
        self.assertIsNone(result.data['parecer'])
        self.assertIsNone(result.data['parecer_em'])
        self.assertIsNone(result.data['auditor'])
        inventory.status_auditoria = Inventario.StatusAuditoria.APROVADO
        inventory.save(update_fields=['status_auditoria'])
        LogAuditoria.objects.create(
            inventario=inventory,
            usuario_auditor=self.manager,
            parecer='Contagem aprovada com evidência clara.',
        )
        result = client.get(status_url)
        self.assertEqual(result.data['status'], Inventario.StatusAuditoria.APROVADO)
        self.assertFalse(result.data['pode_revogar'])
        self.assertFalse(result.data['pode_nova_tentativa'])
        self.assertEqual(result.data['parecer'], 'Contagem aprovada com evidência clara.')
        self.assertIsNotNone(result.data['parecer_em'])
        self.assertTrue(result.data['auditor'])
        client.force_authenticate(self.operator)
        self.assertEqual(client.get(status_url).status_code, 404)
        client.force_authenticate(self.manager)
        retry = client.post(url, data, format='json')
        self.assertEqual(retry.status_code, 201)
        self.assertEqual(retry.data['status'], Inventario.StatusAuditoria.APROVADO)
        self.assertEqual(inventory.itens.count(), 1)
        self.assertTrue(ClasseAtivo.objects.filter(empresa=self.other_manager.empresa, codigo_yolo='gradil').exists())
        client.force_authenticate(self.other_manager)
        self.assertEqual(client.get(status_url).status_code, 404)
        self.assertEqual(client.post(url, data, format='json').status_code, 404)
        inventory.refresh_from_db()
        self.assertEqual(inventory.regra_snapshot, snapshot)
        self.assertEqual(inventory.empresa_id, self.manager.empresa_id)

    def test_revocation_preserves_inventory_and_blocks_audit(self):
        url = reverse('api_inventario_revogar', args=[self.inventory.pk])
        api = APIClient()
        api.force_authenticate(self.other_manager)
        self.assertEqual(api.post(url).status_code, 404)
        api.force_authenticate(self.manager)
        for _ in range(2):
            self.assertEqual(api.post(url).data['status'], 'REVOGADO')
        self.assertEqual(HistoricoEvento.objects.filter(acao='ENVIO_REVOGADO_PELO_OPERADOR').count(), 1)
        self.client.force_login(self.manager)
        self.assertContains(self.client.get(self.audit_url), 'Envio revogado pelo operador')
        self.client.post(self.audit_url, {'acao': 'APROVAR', 'parecer': 'Parecer tardio'})
        self.inventory.refresh_from_db()
        self.assertEqual(self.inventory.status_auditoria, Inventario.StatusAuditoria.REVOGADO)
        self.assertTrue(self.inventory.itens.exists())
        self.assertFalse(LogAuditoria.objects.filter(inventario=self.inventory).exists())
        self.inventory.status_auditoria = Inventario.StatusAuditoria.APROVADO
        self.inventory.save(update_fields=['status_auditoria'])
        self.assertEqual(api.post(url).status_code, 409)
    def test_mobile_table_joint_matches_the_default_bistro_in_its_company(self):
        client = APIClient()
        client.force_authenticate(self.manager)
        bistro = ClasseAtivo.objects.get(empresa=self.manager.empresa, codigo_yolo='mesa_bistro')
        now = timezone.now().isoformat()
        data = {
            'id': str(uuid4()), 'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{'classe_codigo': 'table_joint', 'qtd_detectada_ia': 28, 'qtd_confirmada_humano': 28}],
        }
        url = reverse('api_sincronizar')
        self.assertEqual(client.post(url, data, format='json').status_code, 201)
        item = ItemInventario.objects.get(inventario_id=data['id'])
        self.assertEqual(item.classe_ativo_id, bistro.pk)
        self.assertEqual(item.qtd_confirmada_humano, 28)
        data['id'] = str(uuid4())
        data['itens'][0]['classe_codigo'] = 'Brown-Fold-Table'
        self.assertEqual(client.post(url, data, format='json').status_code, 422)

    @override_settings(MOBILE_DEVICE_REQUIRED=True)
    def test_mobile_contract_with_device_rules_and_photo(self):
        device = {'HTTP_X_DEVICE_UUID': 'mobile-contract-test'}
        client = APIClient()
        response = client.post(reverse('api_login'), {
            'username': self.manager.username,
            'password': 'test-example-F9z2kp',
        }, format='json', **device)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['dispositivo']['status_autorizacao'], 'AUTORIZADO')
        client.credentials(HTTP_AUTHORIZATION='Basic ' + b64encode(
            f'{self.manager.username}:test-example-F9z2kp'.encode(),
        ).decode())
        self.assertEqual(client.get(reverse('api_regras')).status_code, 400)
        self.assertEqual(client.get(reverse('api_regras'), **device).data['limite_edicao_manual_pct'], 20)
        response = client.get(reverse('api_catalogo'), **device)
        self.assertCountEqual([item['codigo_yolo'] for item in response.data], ['gradil', 'mesa_bistro'])

        with BytesIO() as output:
            Image.new('RGB', (2, 2)).save(output, format='PNG')
            encoded = b64encode(output.getvalue()).decode()
        now = timezone.now().isoformat()
        payload = {
            'id': str(uuid4()), 'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{'classe_codigo': 'gradil', 'qtd_detectada_ia': 4,
                       'qtd_confirmada_humano': 4, 'foto_base64': encoded}],
        }
        with TemporaryDirectory() as media_root, self.settings(MEDIA_ROOT=media_root):
            response = client.post(reverse('api_sincronizar'), payload, format='json', **device)
            self.assertEqual(response.status_code, 201)
            photo = Inventario.objects.get(pk=payload['id']).itens.get().foto
            self.assertTrue(photo.storage.exists(photo.name))
            payload['id'] = str(uuid4())
            payload['itens'][0]['foto_base64'] = 'invalid!'
            self.assertEqual(client.post(reverse('api_sincronizar'), payload, format='json', **device).status_code, 422)

        # Mesmo UUID de celular deve aceitar outro usuário/empresa com registro independente (multiusuário / terceirizado)
        other_login = client.post(reverse('api_login'), {
            'username': self.other_manager.username,
            'password': 'test-example-R7m3hv',
        }, format='json', **device)
        self.assertEqual(other_login.status_code, 200)
        self.assertEqual(other_login.data['usuario_id'], str(self.other_manager.pk))
        self.assertEqual(other_login.data['empresa_id'], str(self.other_manager.empresa_id))
        self.assertEqual(DispositivoMovel.objects.filter(uuid_dispositivo='mobile-contract-test').count(), 2)

    @override_settings(MOBILE_DEVICE_REQUIRED=True)
    def test_same_device_uuid_supports_multiple_users_and_companies_independently(self):
        shared_device = {'HTTP_X_DEVICE_UUID': 'ANDROID-SHARED-01', 'HTTP_X_DEVICE_MODEL': 'Pixel Shared'}
        employee_a = Usuario.objects.create_user(
            username='operador-multi', password='test-example-F9z2kp',
            empresa=self.manager.empresa, tipo_operador='FUNCIONARIO',
        )
        contractor_b = Usuario.objects.create_user(
            username='terceirizado-b', password='test-example-F9z2kp',
            empresa=self.other_manager.empresa, tipo_operador='TERCEIRIZADO',
        )
        client = APIClient()
        for user in (self.manager, employee_a, contractor_b):
            response = client.post(reverse('api_login'), {
                'username': user.username,
                'password': 'test-example-F9z2kp',
            }, format='json', **shared_device)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.data['usuario_id'], str(user.pk))
            self.assertEqual(response.data['empresa_id'], str(user.empresa_id))
            self.assertEqual(response.data['dispositivo']['status_autorizacao'], 'AUTORIZADO')

        self.assertEqual(DispositivoMovel.objects.filter(uuid_dispositivo='ANDROID-SHARED-01').count(), 3)

        # Bloquear na empresa A para o gestor não bloqueia o operador da empresa A nem o terceirizado da empresa B
        dev_manager = DispositivoMovel.objects.get(
            empresa=self.manager.empresa, usuario_responsavel=self.manager, uuid_dispositivo='ANDROID-SHARED-01',
        )
        self.client.force_login(self.manager)
        self.client.post(reverse('dispositivo_status', args=[dev_manager.pk]), {'acao': 'BLOQUEAR'})

        blocked = client.post(reverse('api_login'), {
            'username': self.manager.username,
            'password': 'test-example-F9z2kp',
        }, format='json', **shared_device)
        self.assertEqual(blocked.status_code, 403)

        for allowed_user in (employee_a, contractor_b):
            ok = client.post(reverse('api_login'), {
                'username': allowed_user.username,
                'password': 'test-example-F9z2kp',
            }, format='json', **shared_device)
            self.assertEqual(ok.status_code, 200)

        # Um 2º UUID diferente para o mesmo usuário continua nascendo PENDENTE até homologação
        second_device = client.post(reverse('api_login'), {
            'username': employee_a.username,
            'password': 'test-example-F9z2kp',
        }, format='json', HTTP_X_DEVICE_UUID='ANDROID-OTHER-02')
        self.assertEqual(second_device.status_code, 403)
        self.assertEqual(second_device.data['status_autorizacao'], 'PENDENTE')

    @override_settings(PUBLIC_SIGNUP=True)
    def test_public_signup_initializes_company_and_manager(self):
        self.assertContains(self.client.get(reverse('login')), 'Cadastre sua empresa')
        response = self.client.post(reverse('cadastro_empresa'), {
            'razao_social': 'Locadora de teste', 'subdominio': 'locadora-teste',
            'first_name': 'Pessoa', 'last_name': 'Teste', 'email': 'teste@example.com',
            'username': 'gestor-cadastro', 'password1': 'example-test-Js3Tm7',
            'password2': 'example-test-Js3Tm7',
        })
        self.assertRedirects(response, reverse('login'))
        manager = Usuario.objects.get(username='gestor-cadastro')
        self.assertEqual(manager.tipo_operador, 'GESTOR')
        self.assertEqual(manager.empresa.subdominio, 'locadora-teste')
        self.assertEqual(manager.empresa.regras_operacionais.count(), 2)
        self.assertTrue(manager.empresa.classes_ativos.exists())

    @override_settings(PUBLIC_SIGNUP=False)
    def test_invites_are_scoped_single_use_revocable_and_bound_to_email(self):
        self.assertEqual(self.client.get(reverse('cadastro_empresa')).status_code, 404)
        invitations = reverse('convites_gestor')
        self.client.force_login(self.manager)
        created = self.client.post(invitations, {'email': 'gestor-convidado@example.test'})
        url = created.context['link']
        invite = ConviteGestor.objects.get(empresa=self.manager.empresa)
        self.client.force_login(self.other_manager)
        self.assertEqual(self.client.post(invitations, {'revogar': invite.pk}).status_code, 404)
        self.client.logout()
        data = {
            'first_name': 'Gestor', 'last_name': 'Convidado', 'email': 'trocado@example.test',
            'username': 'gestor-convidado', 'password1': 'Independent-pass-306',
            'password2': 'Independent-pass-306',
        }
        self.assertRedirects(self.client.post(url, data), reverse('login'))
        user = Usuario.objects.get(username='gestor-convidado')
        self.assertEqual(user.empresa_id, self.manager.empresa_id)
        self.assertEqual(user.email, 'gestor-convidado@example.test')
        self.assertEqual(self.client.post(url, data).status_code, 404)
        for field in ('expira_em', 'revogado_em'):
            other, token = ConviteGestor.emitir('outro@example.test')
            ConviteGestor.objects.filter(pk=other.pk).update(**{field: timezone.now() - timedelta(seconds=1)})
            self.assertEqual(self.client.get(reverse('aceitar_convite_gestor', args=[token])).status_code, 404)
        _, token = ConviteGestor.emitir('primeiro@example.test')
        data.update(username='gestor-empresa-nova', razao_social='Empresa Nova', subdominio='empresa-nova')
        self.assertRedirects(self.client.post(reverse('aceitar_convite_gestor', args=[token]), data), reverse('login'))
        self.assertEqual(Usuario.objects.get(username='gestor-empresa-nova').empresa.subdominio, 'empresa-nova')

    def test_task_inventory_uses_server_order_and_requires_approved_delivery(self):
        now = timezone.now()
        order = SolicitacaoInteresse.objects.create(
            empresa=self.manager.empresa, status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
            data_inicio_evento=now.date(), data_fim_evento=now.date(),
        )
        ItemSolicitacaoInteresse.objects.create(
            solicitacao=order, classe_ativo=self.inventory.itens.get().classe_ativo,
            quantidade_solicitada=2,
        )
        task = NotificacaoInterna.objects.create(
            empresa=order.empresa, solicitacao=order, aceita_por=self.operator, aceita_em=now,
            tipo=NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL,
        )
        import base64
        tiny_gif = base64.b64encode(
            b'GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!'
            b'\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00'
            b'\x00\x02\x02D\x01\x00;'
        ).decode('ascii')
        data = {
            'id': str(uuid4()), 'tarefa_id': str(task.pk), 'etapa_locacao': 'DEVOLUCAO',
            'data_hora_inicio': now.isoformat(), 'data_hora_fim': now.isoformat(),
            'itens': [{'classe_codigo': 'gradil', 'qtd_detectada_ia': 2, 'qtd_confirmada_humano': 2, 'foto_base64': tiny_gif}],
        }
        url = reverse('api_sincronizar')
        api = APIClient()
        api.force_authenticate(self.manager)
        self.assertEqual(api.post(url, data, format='json').status_code, 404)
        api.force_authenticate(self.operator)
        self.assertEqual(api.post(url, data, format='json').status_code, 409)
        data['etapa_locacao'] = 'ENTREGA'
        self.assertEqual(api.post(url, data, format='json').status_code, 201)
        self.assertEqual(api.post(url, data, format='json').status_code, 201)
        inventory = Inventario.objects.get(pk=data['id'])
        self.assertEqual((inventory.solicitacao_id, inventory.tarefa_id), (order.pk, task.pk))
        self.client.force_login(self.manager)
        self.client.post(reverse('inventario_auditar', args=[inventory.pk]), {
            'acao': 'APROVAR', 'parecer': 'Conferido no local.',
        })
        order.refresh_from_db()
        self.assertEqual(order.status_logistica, SolicitacaoInteresse.StatusLogistica.ENTREGA_REALIZADA)
        data.update(id=str(uuid4()), etapa_locacao='DEVOLUCAO')
        self.assertEqual(api.post(url, data, format='json').status_code, 201)
        order.status = SolicitacaoInteresse.StatusEsteira.CANCELADO_POR_LOGISTICA
        order.save(update_fields=['status'])
        self.assertEqual(api.get(reverse('api_tarefas')).data, [])
        denied = api.post(reverse('api_tarefa_aceitar', args=[task.pk]))
        self.assertEqual((denied.status_code, denied.data['codigo']), (409, 'PEDIDO_INDISPONIVEL'))
        self.assertEqual(api.post(url, data, format='json').status_code, 201)
        data['id'] = str(uuid4())
        denied = api.post(url, data, format='json')
        self.assertEqual((denied.status_code, denied.data['codigo']), (409, 'PEDIDO_INDISPONIVEL'))
        self.assertFalse(Inventario.objects.filter(pk=data['id']).exists())

    @override_settings(WHATSAPP_WEBHOOK_ENABLED=False)
    def test_notifications_load_without_whatsapp(self):
        self.client.force_login(self.manager)
        response = self.client.get(reverse('central_notificacoes'))
        self.assertContains(response, 'Notificações e trilha de auditoria')
        self.assertNotContains(response, '/api/webhooks/whatsapp/')

    def test_user_creation_redirects_to_list_and_repeat_stays_unique(self):
        self.client.force_login(self.manager)
        url = reverse('usuario_novo')
        data = {
            'first_name': 'Pessoa', 'last_name': 'Teste', 'username': 'novo.operador',
            'email': 'novo@example.com', 'password': 'example-test-K9P4h',
            'tipo_operador': 'FUNCIONARIO', 'matricula': 'NOVO-01',
        }
        self.assertRedirects(self.client.post(url, data), reverse('usuario_list'))
        self.assertContains(self.client.get(reverse('usuario_list')), 'novo.operador')
        self.assertEqual(self.client.post(url, data).status_code, 200)
        self.assertEqual(Usuario.objects.filter(username='novo.operador').count(), 1)

    def test_rules_can_pause_the_window_without_erasing_it(self):
        form = RegraOperacionalForm(data={
            'tolerancia_erro_ia_pct': '10', 'limite_edicao_manual_pct': '10',
            'horario_inicio': '08:30', 'horario_fim': '18:00',
        }, instance=RegraOperacionalMobile(empresa=self.manager.empresa, tipo_operador_alvo='FUNCIONARIO'))
        self.assertTrue(form.is_valid(), form.errors)
        rule = form.save()
        self.assertEqual(rule.horario_inicio, time(8, 30))
        self.assertIsNone(mobile_policy(self.manager)['horario_inicio'])
        rule.limite_horario_ativo = True
        rule.save()
        self.assertEqual(mobile_policy(self.manager)['horario_inicio'], '08:30')
        invalid = RegraOperacionalForm(data={'tolerancia_erro_ia_pct': '10.5', 'limite_edicao_manual_pct': '10'})
        self.assertIn('tolerancia_erro_ia_pct', invalid.errors)

    def test_approved_order_task_and_stock_return(self):
        company = self.manager.empresa
        asset = self.inventory.itens.get().classe_ativo
        asset.estoque_total = 20
        asset.save(update_fields=['estoque_total'])
        today = timezone.localdate()
        order = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Cliente teste', data_inicio_evento=today,
            data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order, classe_ativo=asset, quantidade_solicitada=8)
        self.assertEqual(calculate_stock([asset], today, today, company=company)[asset.pk][0], 12)
        self.client.force_login(self.manager)
        task = {
            'destinatario': self.operator.pk, 'solicitacao': order.pk,
            'tipo': 'TAREFA_OPERACIONAL', 'titulo': 'Entrega', 'mensagem': 'Separar os itens.',
        }
        with patch('siga_core.views.send_notification_email', return_value='') as send:
            self.assertRedirects(self.client.post(reverse('central_notificacoes'), task), reverse('central_notificacoes'))
            send.assert_called_once()
        notice = NotificacaoInterna.objects.get(titulo='Entrega')
        self.assertEqual(notice.solicitacao, order)
        self.client.force_login(self.operator)
        self.assertEqual(self.client.get(reverse('central_notificacoes')).status_code, 403)

        self.client.force_login(self.manager)
        data = {'acao': 'APROVAR', 'parecer': 'Conferido', 'solicitacao': order.pk}
        self.client.post(self.audit_url, {**data, 'etapa_locacao': 'DEVOLUCAO'})
        self.inventory.refresh_from_db()
        self.assertIsNone(self.inventory.solicitacao_id)
        item = self.inventory.itens.get()
        item.qtd_confirmada_humano = 10
        item.save(update_fields=['qtd_confirmada_humano'])
        previous_status = self.inventory.status_auditoria
        self.client.post(self.audit_url, {**data, 'etapa_locacao': 'ENTREGA'})
        self.inventory.refresh_from_db()
        self.assertEqual(self.inventory.status_auditoria, previous_status)
        self.assertIsNone(self.inventory.solicitacao_id)
        self.assertFalse(self.inventory.logs_auditoria.exists())
        item.qtd_confirmada_humano = 8
        item.save(update_fields=['qtd_confirmada_humano'])
        self.client.post(self.audit_url, {**data, 'etapa_locacao': 'ENTREGA'})
        self.inventory.refresh_from_db()
        self.assertEqual(self.inventory.etapa_locacao, 'ENTREGA')
        delivered_item = self.inventory.itens.get()
        delivered_item.qtd_confirmada_humano = 10
        delivered_item.save(update_fields=['qtd_confirmada_humano'])
        self.assertEqual(calculate_stock([asset], today, today, company=company)[asset.pk][0], 10)
        now = timezone.now()
        returned = Inventario.objects.create(
            empresa=company, usuario=self.manager, data_hora_inicio=now, data_hora_fim=now,
        )
        ItemInventario.objects.create(
            inventario=returned, classe_ativo=asset, qtd_detectada_ia=8, qtd_confirmada_humano=8,
        )
        self.client.post(reverse('inventario_auditar', args=[returned.pk]), {**data, 'etapa_locacao': 'DEVOLUCAO'})
        returned.refresh_from_db()
        self.assertIsNone(returned.solicitacao_id)
        self.assertEqual(calculate_stock([asset], today, today, company=company)[asset.pk][0], 10)
        returned.itens.update(qtd_confirmada_humano=10)
        self.client.post(reverse('inventario_auditar', args=[returned.pk]), {**data, 'etapa_locacao': 'DEVOLUCAO'})
        returned.refresh_from_db()
        self.assertEqual(returned.solicitacao, order)
        self.assertEqual(calculate_stock([asset], today, today, company=company)[asset.pk][0], 20)

    @override_settings(RESEND_API_KEY='test-key', SIGA_EMAIL_FROM='siga@example.com')
    def test_email_audit_records_provider_acceptance(self):
        self.operator.email = 'operator@example.com'
        notification = NotificacaoInterna.objects.create(
            empresa=self.manager.empresa, destinatario=self.operator,
            titulo='Campo', mensagem='Conferir entrega.',
        )
        notification.destinatario = self.operator
        request = RequestFactory().get('/notificacoes/', secure=True)
        request.user = self.manager
        with patch('siga_core.notification_email.urlopen') as send:
            send.return_value.__enter__.return_value = BytesIO(b'{"id": "test-email"}')
            self.assertEqual(send_notification_email(notification, request), '')
        payload = json.loads(send.call_args.args[0].data)
        self.assertEqual(payload['to'], ['operator@example.com'])
        self.assertIn('Conferir entrega.', payload['text'])
        event = HistoricoEvento.objects.get(acao='EMAIL_ACEITO_PELO_PROVEDOR')
        self.assertEqual(event.payload['id_provedor'], 'test-email')
        self.assertEqual(send.call_args.args[0].get_header('User-agent'), 'SIGA/1.0')
        with patch('siga_core.notification_email.urlopen', side_effect=HTTPError(
            'https://api.resend.com/emails', 403, 'Forbidden', None, BytesIO(),
        )):
            self.assertTrue(send_notification_email(notification, request))
        self.assertEqual(HistoricoEvento.objects.get(acao='EMAIL_FALHA').payload['http_status'], 403)

    def test_open_task_is_claimed_once_and_notifies_creator(self):
        task = NotificacaoInterna.objects.create(
            empresa=self.manager.empresa, criada_por=self.manager, tipo='TAREFA_OPERACIONAL',
            titulo='Retirada', mensagem='Recolher os itens.',
        )
        api = APIClient()
        api.force_authenticate(self.operator)
        url = reverse('api_tarefa_aceitar', args=[task.pk])
        self.assertEqual(api.get(reverse('api_tarefas')).data[0]['id'], task.pk)
        with patch('siga_core.views.send_notification_email') as send:
            self.assertEqual(api.post(url).status_code, 200)
            self.assertEqual(api.post(url).status_code, 200)
            send.assert_called_once()
        self.assertEqual(NotificacaoInterna.objects.get(titulo='Tarefa aceita').destinatario, self.manager)
        api.force_authenticate(self.manager)
        self.assertFalse(api.get(reverse('api_tarefas')).data)
        self.assertEqual(api.post(url).status_code, 409)
        api.force_authenticate(self.other_manager)
        self.assertEqual(api.post(url).status_code, 404)

    @override_settings(RESEND_API_KEY='test-key', SIGA_EMAIL_FROM='siga@example.com')
    def test_customer_update_respects_channel_consent(self):
        today = timezone.localdate()
        order = SolicitacaoInteresse.objects.create(
            empresa=self.manager.empresa, email_solicitante='cliente@example.com',
            data_inicio_evento=today, data_fim_evento=today,
            status_logistica=SolicitacaoInteresse.StatusLogistica.ENTREGA_CAMINHO,
        )
        with patch('siga_core.notification_email.urlopen') as send:
            send_customer_update(order, self.manager)
            send.assert_not_called()
            order.aceita_atualizacoes_email = True
            send.return_value.__enter__.return_value = BytesIO(b'{"id":"test-customer-email"}')
            send_customer_update(order, self.manager)
            send.assert_called_once()
        payload = json.loads(send.call_args.args[0].data)
        self.assertEqual(payload['to'], ['cliente@example.com'])
        event = HistoricoEvento.objects.get(solicitacao_vinculada=order)
        self.assertEqual(event.canal, HistoricoEvento.CanalComunicacao.EMAIL)
        self.assertEqual(event.acao, 'ATUALIZACAO_CLIENTE_ACEITA')
        self.assertEqual(event.payload['id_provedor'], 'test-customer-email')

    @override_settings(NOTIFICATION_PREVIEW=True, RESEND_API_KEY='test-key', SIGA_EMAIL_FROM='siga@example.com')
    def test_notification_preview_captures_messages_without_sending_or_sharing(self):
        self.manager.email = 'gestor@example.test'
        self.manager.save(update_fields=['email'])
        today = timezone.localdate()
        order = SolicitacaoInteresse.objects.create(
            empresa=self.manager.empresa, email_solicitante='cliente@example.test',
            telefone_whatsapp='65999999999', data_inicio_evento=today, data_fim_evento=today,
            status_logistica=SolicitacaoInteresse.StatusLogistica.ENTREGA_CAMINHO,
        )
        client = Client()
        client.force_login(self.manager)
        url = reverse('central_notificacoes')
        with patch('siga_core.notification_email.urlopen') as send:
            send_customer_update(order, self.manager)
            self.assertFalse(HistoricoEvento.objects.filter(acao='NOTIFICACAO_SIMULADA').exists())
            order.aceita_atualizacoes_email = order.aceita_atualizacoes_whatsapp = True
            send_customer_update(order, self.manager)
            self.assertRedirects(client.post(url, {'acao': 'GERAR_DIGEST'}), url)
            send.assert_not_called()
        self.assertEqual(HistoricoEvento.objects.filter(acao='NOTIFICACAO_SIMULADA').count(), 3)
        response = client.get(url)
        for recipient in ('gestor@example.test', 'cliente@example.test', '5565999999999'):
            self.assertContains(response, recipient)
        client.force_login(self.other_manager)
        self.assertNotContains(client.get(url), 'cliente@example.test')
        client.force_login(self.operator)
        self.assertEqual(client.get(url).status_code, 403)
        client.force_login(self.manager)
        with self.settings(NOTIFICATION_PREVIEW=False):
            self.assertNotContains(client.get(url), 'Caixa de saída de teste')

    def test_asset_deletion_requires_manager_and_preserves_history(self):
        used = self.inventory.itens.get().classe_ativo
        unused = ClasseAtivo.objects.create(empresa=self.manager.empresa, nome_classe='Ativo sem vínculos')
        url = reverse('ativo_excluir', args=[unused.pk])
        self.client.force_login(self.operator)
        self.assertEqual(self.client.post(url).status_code, 403)
        self.client.force_login(self.other_manager)
        self.assertEqual(self.client.post(url).status_code, 404)
        self.client.force_login(self.manager)
        self.assertContains(self.client.get(url), unused.nome_classe)
        self.assertRedirects(self.client.post(url), reverse('ativo_list'))
        self.assertFalse(ClasseAtivo.objects.filter(pk=unused.pk).exists())
        self.assertRedirects(self.client.post(reverse('ativo_excluir', args=[used.pk])), reverse('ativo_list'))
        self.assertTrue(ClasseAtivo.objects.filter(pk=used.pk).exists())

    def test_third_party_inactivity_and_manual_reactivation(self):
        company = self.manager.empresa
        old = timezone.now() - timedelta(days=11)
        contractor = Usuario.objects.create_user(
            username='terceirizado-inativo', empresa=company, tipo_operador='TERCEIRIZADO',
            date_joined=old, ultima_atividade=old,
        )
        self.client.force_login(self.manager)
        self.assertRedirects(
            self.client.post(reverse('usuario_inatividade'), {'dias': '10'}), reverse('usuario_list'),
        )
        self.assertContains(self.client.get(reverse('usuario_list')), 'Bloqueado por inatividade')
        api = APIClient()
        api.force_authenticate(Usuario.objects.get(pk=contractor.pk))
        self.assertEqual(api.get(reverse('api_regras')).status_code, 403)
        employee = Usuario.objects.create_user(
            username='funcionario-inativo', empresa=company, date_joined=old, ultima_atividade=old,
        )
        api.force_authenticate(employee)
        self.assertEqual(api.get(reverse('api_regras')).status_code, 200)
        session = Client()
        session.force_login(contractor)
        Usuario.objects.filter(pk=contractor.pk).update(last_login=old)
        self.assertEqual(session.get(reverse('dashboard')).status_code, 403)
        target = reverse('usuario_status', args=[contractor.pk])
        self.client.post(target, {'acao': 'ATIVAR'})
        api.force_authenticate(Usuario.objects.get(pk=contractor.pk))
        self.assertEqual(api.get(reverse('api_regras')).status_code, 200)
        self.assertEqual(session.get(reverse('dashboard')).status_code, 403)
        self.client.post(target, {'acao': 'BLOQUEAR'})
        self.assertEqual(session.get(reverse('dashboard')).status_code, 403)
        self.client.post(reverse('usuario_inatividade'), {'dias': ''})
        company.refresh_from_db()
        self.assertIsNone(company.dias_inatividade_terceirizado)

    def test_employee_and_contractor_devices_expire_and_can_be_unlocked(self):
        old = timezone.now() - timedelta(days=11)
        contractor = Usuario.objects.create_user(
            username='operador-terceirizado', empresa=self.manager.empresa, tipo_operador='TERCEIRIZADO',
        )
        self.client.force_login(self.manager)
        self.client.post(reverse('dispositivo_inatividade'), {'dias': '10'})
        for user in (self.operator, contractor, self.manager):
            with self.subTest(profile=user.tipo_operador):
                device = DispositivoMovel.objects.create(
                    empresa=self.manager.empresa, usuario_responsavel=user,
                    uuid_dispositivo=f'TEST-{user.tipo_operador}', ultima_atuacao=old,
                )
                api = APIClient()
                api.force_authenticate(Usuario.objects.get(pk=user.pk))
                headers = {'HTTP_X_DEVICE_UUID': device.uuid_dispositivo}
                result = api.get(reverse('api_regras'), **headers)
                if user == self.manager:
                    self.assertEqual(result.status_code, 200)
                else:
                    self.assertEqual(result.status_code, 403)
                    device.refresh_from_db()
                    self.assertEqual(device.ultima_atuacao, old)
                    self.client.post(reverse('dispositivo_status', args=[device.pk]), {'acao': 'AUTORIZAR'})
                    self.assertEqual(api.get(reverse('api_regras'), **headers).status_code, 200)

    def test_audit_detail_photo_eager_and_clean_yolo_catalog_labels(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from siga_core.catalogo_ia import CLASSES_POR_CODIGO

        self.assertIn('mesa_bistro', CLASSES_POR_CODIGO)
        self.assertEqual(CLASSES_POR_CODIGO['mesa_bistro']['nome'], 'Bistrô Marrom')
        self.assertEqual(CLASSES_POR_CODIGO['black_fold_table']['nome'], 'Bistrô Preto')
        self.assertNotIn('brown_fold_table', CLASSES_POR_CODIGO)

        item = self.inventory.itens.get()
        tiny_gif = (
            b'GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!'
            b'\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00'
            b'\x00\x02\x02D\x01\x00;'
        )
        item.foto.save('audit_e2e_test.gif', SimpleUploadedFile('audit_e2e_test.gif', tiny_gif, content_type='image/gif'))
        try:
            self.client.force_login(self.manager)
            response = self.client.get(self.audit_url)
            self.assertEqual(response.status_code, 200)
            self.assertContains(response, f'/media/{item.foto.name}')
            self.assertContains(response, 'loading="eager"')
            self.assertNotContains(response, 'loading="lazy"')
        finally:
            if item.foto:
                item.foto.delete(save=True)

    def test_operational_rule_schedule_window_overnight_and_snapshot(self):
        from datetime import datetime, time
        from uuid import uuid4

        regra = RegraOperacionalMobile.objects.create(
            empresa=self.manager.empresa,
            tipo_operador_alvo='FUNCIONARIO',
            limite_horario_ativo=True,
            horario_inicio=time(8, 0),
            horario_fim=time(9, 0),
            versao=3,
        )
        asset = self.inventory.itens.get().classe_ativo
        api = APIClient()
        api.force_authenticate(self.operator)
        tz = timezone.get_current_timezone()

        def payload(dt):
            return {
                'id': str(uuid4()),
                'data_hora_inicio': dt.isoformat(),
                'data_hora_fim': dt.isoformat(),
                'itens': [{
                    'classe_codigo': asset.codigo_yolo,
                    'qtd_detectada_ia': 5,
                    'qtd_confirmada_humano': 5,
                }],
            }

        # 12:00 fora da janela 08:00-09:00 -> 422 recuperavel
        fora = datetime(2026, 12, 7, 12, 0, tzinfo=tz)
        resp_fora = api.post(reverse('api_sincronizar'), payload(fora), format='json')
        self.assertEqual(resp_fora.status_code, 422)
        self.assertIn('horario_operacional', resp_fora.data['detalhes'])
        self.assertEqual(resp_fora.data['regra_operacional']['versao'], 3)

        # 08:30 dentro da janela 08:00-09:00 -> 201 + snapshot preservado mesmo apos mudanca de regra
        dentro = datetime(2026, 12, 7, 8, 30, tzinfo=tz)
        body_ok = payload(dentro)
        resp_ok = api.post(reverse('api_sincronizar'), body_ok, format='json')
        self.assertEqual(resp_ok.status_code, 201)

        # Gestor altera regra para turno noturno 22:00-06:00 (versao 4)
        regra.horario_inicio = time(22, 0)
        regra.horario_fim = time(6, 0)
        regra.versao = 4
        regra.save()

        inv_hist = Inventario.objects.get(pk=body_ok['id'])
        self.assertEqual(inv_hist.regra_snapshot['versao'], 3)
        self.assertEqual(inv_hist.regra_snapshot['horario_inicio'], '08:00')
        self.assertEqual(inv_hist.regra_snapshot['horario_fim'], '09:00')
        self.assertTrue(inv_hist.regra_snapshot['limite_horario_ativo'])
        self.assertIn('fuso_horario', inv_hist.regra_snapshot)

        # Turno cruzando meia-noite: 23:30 e 02:00 aceitos; 12:00 rejeitado
        self.assertEqual(api.post(reverse('api_sincronizar'), payload(datetime(2026, 12, 7, 23, 30, tzinfo=tz)), format='json').status_code, 201)
        self.assertEqual(api.post(reverse('api_sincronizar'), payload(datetime(2026, 12, 8, 2, 0, tzinfo=tz)), format='json').status_code, 201)
        self.assertEqual(api.post(reverse('api_sincronizar'), payload(datetime(2026, 12, 8, 12, 0, tzinfo=tz)), format='json').status_code, 422)

    def test_evidence_validation_storage_failure_cleanup_and_resend_preservation(self):
        import base64
        from uuid import uuid4
        from django.core.files.uploadedfile import SimpleUploadedFile

        asset = self.inventory.itens.get().classe_ativo
        api = APIClient()
        api.force_authenticate(self.operator)
        now = timezone.now().isoformat()

        # 1. Upload direto corrompido rejeitado via serializer
        from .serializers import ItemInventarioSyncSerializer
        bad_file = SimpleUploadedFile('corrompida.jpg', b'nao-eh-uma-imagem-valida', content_type='image/jpeg')
        ser = ItemInventarioSyncSerializer(data={
            'classe_codigo': asset.codigo_yolo,
            'qtd_detectada_ia': 2,
            'qtd_confirmada_humano': 2,
            'foto': bad_file,
        })
        self.assertFalse(ser.is_valid())
        self.assertIn('foto', ser.errors)

        # 2. Reenvio com mesmo UUID preserva midia ja confirmada
        tiny_gif = (
            b'GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!'
            b'\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00'
            b'\x00\x02\x02D\x01\x00;'
        )
        inv_id = str(uuid4())
        body = {
            'id': inv_id,
            'data_hora_inicio': now,
            'data_hora_fim': now,
            'itens': [{
                'classe_codigo': asset.codigo_yolo,
                'qtd_detectada_ia': 3,
                'qtd_confirmada_humano': 3,
                'foto_base64': base64.b64encode(tiny_gif).decode('ascii'),
            }],
        }
        r1 = api.post(reverse('api_sincronizar'), body, format='json')
        self.assertEqual(r1.status_code, 201)
        saved_item = ItemInventario.objects.get(inventario_id=inv_id)
        foto_name = saved_item.foto.name
        try:
            self.assertTrue(foto_name)
            self.assertTrue(saved_item.foto.storage.exists(foto_name))
            # Reenvio sem foto com mesmo UUID nao apaga nem sobrescreve evidencia confirmada
            r2 = api.post(reverse('api_sincronizar'), {
                'id': inv_id,
                'data_hora_inicio': now,
                'data_hora_fim': now,
                'itens': [{'classe_codigo': asset.codigo_yolo, 'qtd_detectada_ia': 3, 'qtd_confirmada_humano': 3}],
            }, format='json')
            self.assertEqual(r2.status_code, 201)
            saved_item.refresh_from_db()
            self.assertEqual(saved_item.foto.name, foto_name)
            self.assertTrue(saved_item.foto.storage.exists(foto_name))
        finally:
            if saved_item.foto:
                saved_item.foto.delete(save=False)

        # 3. Falha de armazenamento (OSError) faz rollback sem deixar inventario nem arquivo orfao
        fail_id = str(uuid4())
        with patch('django.core.files.storage.FileSystemStorage._save', side_effect=OSError('Disk full')):
            r_fail = api.post(reverse('api_sincronizar'), {
                'id': fail_id,
                'data_hora_inicio': now,
                'data_hora_fim': now,
                'itens': [{
                    'classe_codigo': asset.codigo_yolo,
                    'qtd_detectada_ia': 2,
                    'qtd_confirmada_humano': 2,
                    'foto_base64': base64.b64encode(tiny_gif).decode('ascii'),
                }],
            }, format='json')
        self.assertEqual(r_fail.status_code, 503)
        self.assertEqual(r_fail.data['codigo'], 'ERRO_ARMAZENAMENTO')
        self.assertFalse(Inventario.objects.filter(pk=fail_id).exists())

    def test_physical_stock_separates_in_field_overdue_and_future_projection(self):
        from .stock import annotate_stock, physical_stock

        company = self.manager.empresa
        asset = self.inventory.itens.get().classe_ativo
        asset.estoque_total = 20
        asset.save(update_fields=['estoque_total'])
        today = timezone.localdate()

        # Pedido futuro aprovado (nao entregue ainda): reserva projetada de 6, mas 0 em campo hoje
        futuro = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Futuro',
            data_inicio_evento=today + timedelta(days=5),
            data_fim_evento=today + timedelta(days=6),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=futuro, classe_ativo=asset, quantidade_solicitada=6)

        # Pedido atrasado (evento terminou ontem) ja entregue (4 unidades em campo atrasadas)
        atrasado = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Atrasado',
            data_inicio_evento=today - timedelta(days=2),
            data_fim_evento=today - timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=atrasado, classe_ativo=asset, quantidade_solicitada=4)
        inv_ent = Inventario.objects.create(
            empresa=company, usuario=self.operator, solicitacao=atrasado,
            etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
            status_auditoria=Inventario.StatusAuditoria.APROVADO,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        ItemInventario.objects.create(
            inventario=inv_ent, classe_ativo=asset, qtd_detectada_ia=4, qtd_confirmada_humano=4,
        )

        phys = physical_stock([asset], company=company)[asset.pk]
        self.assertEqual(phys['em_campo'], 4)
        self.assertEqual(phys['atrasado'], 4)
        self.assertEqual(phys['saldo_fisico'], 16)

        # Projecao para data futura considera 4 em campo atrasados + 6 reservados futuros = 10 disponiveis
        annotate_stock([asset], company, today + timedelta(days=5), today + timedelta(days=6))
        self.assertEqual(asset.saldo_fisico, 16)
        self.assertEqual(asset.em_campo, 4)
        self.assertEqual(asset.atrasado, 4)
        self.assertEqual(asset.disponivel, 10)

    def test_authorized_surplus_delivery_and_stock_cap(self):
        from .stock import physical_stock

        company = self.manager.empresa
        asset = self.inventory.itens.get().classe_ativo
        asset.estoque_total = 20
        asset.save(update_fields=['estoque_total'])
        today = timezone.localdate()
        order = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Evento Excedente',
            data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order, classe_ativo=asset, quantidade_solicitada=8)
        item = self.inventory.itens.get()
        item.qtd_confirmada_humano = 25
        item.save(update_fields=['qtd_confirmada_humano'])

        self.client.force_login(self.manager)
        # Mesmo com autorizar_excedente, nao permite exceder estoque_total (25 > 20)
        self.client.post(self.audit_url, {
            'acao': 'APROVAR', 'parecer': 'Excedente acima do estoque',
            'solicitacao': order.pk, 'etapa_locacao': 'ENTREGA', 'autorizar_excedente': '1',
        })
        self.inventory.refresh_from_db()
        self.assertIsNone(self.inventory.solicitacao_id)

        # Entrega 10 para pedido 8 com autorizacao do gestor -> aprovado, 10 em campo, saldo fisico 10
        item.qtd_confirmada_humano = 10
        item.save(update_fields=['qtd_confirmada_humano'])
        self.client.post(self.audit_url, {
            'acao': 'APROVAR', 'parecer': 'Cliente pediu 2 mesas extras no local',
            'solicitacao': order.pk, 'etapa_locacao': 'ENTREGA', 'autorizar_excedente': '1',
        })
        self.inventory.refresh_from_db()
        self.assertEqual(self.inventory.status_auditoria, Inventario.StatusAuditoria.APROVADO)
        self.assertEqual(self.inventory.solicitacao, order)
        self.assertEqual(physical_stock([asset], company=company)[asset.pk]['em_campo'], 10)
        self.assertEqual(physical_stock([asset], company=company)[asset.pk]['saldo_fisico'], 10)
        self.assertEqual(calculate_stock([asset], today, today, company=company)[asset.pk][0], 10)
        evento = HistoricoEvento.objects.filter(solicitacao_vinculada=order, acao='ETAPA_LOGISTICA_CONCLUIDA').latest('criado_em')
        self.assertTrue(evento.payload.get('excedente_autorizado'))

    def test_partial_return_two_steps_and_loss_registration(self):
        from .stock import order_field_balance, physical_stock

        company = self.manager.empresa
        asset = self.inventory.itens.get().classe_ativo
        asset.estoque_total = 30
        asset.save(update_fields=['estoque_total'])
        today = timezone.localdate()
        self.client.force_login(self.manager)

        # Caso 1: entrega 8 -> devolucao parcial 7 -> devolucao complementar 1
        order1 = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Parcial',
            data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order1, classe_ativo=asset, quantidade_solicitada=8)
        ent1 = Inventario.objects.create(
            empresa=company, usuario=self.operator, solicitacao=order1,
            etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
            status_auditoria=Inventario.StatusAuditoria.APROVADO,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        ItemInventario.objects.create(inventario=ent1, classe_ativo=asset, qtd_detectada_ia=8, qtd_confirmada_humano=8)

        ret1 = Inventario.objects.create(
            empresa=company, usuario=self.operator,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        ItemInventario.objects.create(inventario=ret1, classe_ativo=asset, qtd_detectada_ia=7, qtd_confirmada_humano=7)
        self.client.post(reverse('inventario_auditar', args=[ret1.pk]), {
            'acao': 'APROVAR', 'parecer': 'Devolucao parcial 7 de 8',
            'solicitacao': order1.pk, 'etapa_locacao': 'DEVOLUCAO', 'modo_devolucao': 'PARCIAL',
        })
        ret1.refresh_from_db()
        order1.refresh_from_db()
        self.assertEqual(ret1.status_auditoria, Inventario.StatusAuditoria.APROVADO)
        self.assertNotEqual(order1.status_logistica, SolicitacaoInteresse.StatusLogistica.RETIRADA_REALIZADA)
        self.assertEqual(order_field_balance(order1), {asset.pk: 1})
        self.assertEqual(physical_stock([asset], company=company)[asset.pk]['em_campo'], 1)
        self.assertEqual(calculate_stock([asset], today, today, company=company)[asset.pk][0], 29)

        # Segunda devolucao de 1 encerra o pedido
        ret2 = Inventario.objects.create(
            empresa=company, usuario=self.operator,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        ItemInventario.objects.create(inventario=ret2, classe_ativo=asset, qtd_detectada_ia=1, qtd_confirmada_humano=1)
        self.client.post(reverse('inventario_auditar', args=[ret2.pk]), {
            'acao': 'APROVAR', 'parecer': 'Ultima unidade devolvida',
            'solicitacao': order1.pk, 'etapa_locacao': 'DEVOLUCAO',
        })
        order1.refresh_from_db()
        self.assertEqual(order1.status_logistica, SolicitacaoInteresse.StatusLogistica.RETIRADA_REALIZADA)
        self.assertEqual(order_field_balance(order1), {})
        self.assertEqual(calculate_stock([asset], today, today, company=company)[asset.pk][0], 30)

        # Caso 2: entrega 25 -> retirada 24 com registro de 1 perda -> estoque_total baixa para 29 e pedido encerra
        order2 = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Perda',
            data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order2, classe_ativo=asset, quantidade_solicitada=25)
        ent2 = Inventario.objects.create(
            empresa=company, usuario=self.operator, solicitacao=order2,
            etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
            status_auditoria=Inventario.StatusAuditoria.APROVADO,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        ItemInventario.objects.create(inventario=ent2, classe_ativo=asset, qtd_detectada_ia=25, qtd_confirmada_humano=25)

        ret_perda = Inventario.objects.create(
            empresa=company, usuario=self.operator,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        item_ret = ItemInventario.objects.create(inventario=ret_perda, classe_ativo=asset, qtd_detectada_ia=24, qtd_confirmada_humano=24)
        self.client.post(reverse('inventario_auditar', args=[ret_perda.pk]), {
            'acao': 'APROVAR', 'parecer': '1 unidade quebrada no evento',
            'solicitacao': order2.pk, 'etapa_locacao': 'DEVOLUCAO', 'modo_devolucao': 'PERDA',
        })
        order2.refresh_from_db()
        asset.refresh_from_db()
        item_ret.refresh_from_db()
        self.assertEqual(order2.status_logistica, SolicitacaoInteresse.StatusLogistica.RETIRADA_REALIZADA)
        self.assertEqual(item_ret.qtd_perda, 1)
        self.assertEqual(asset.estoque_total, 29)
        self.assertEqual(order_field_balance(order2), {})
        self.assertTrue(HistoricoEvento.objects.filter(solicitacao_vinculada=order2, acao='PERDA_REGISTRADA_NA_DEVOLUCAO').exists())

    def test_manual_only_assets_enabled_in_catalog_tasks_and_mixed_sync(self):
        from uuid import uuid4

        company = self.manager.empresa
        detectavel = self.inventory.itens.get().classe_ativo
        manual = ClasseAtivo.objects.create(
            empresa=company, nome_classe='Toalha Branca', codigo_yolo='', somente_manual=True, estoque_total=50,
        )
        today = timezone.localdate()
        order = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Pedido Misto',
            data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order, classe_ativo=detectavel, quantidade_solicitada=8)
        ItemSolicitacaoInteresse.objects.create(solicitacao=order, classe_ativo=manual, quantidade_solicitada=2)

        # Publicacao de tarefa para pedido misto permitida
        self.client.force_login(self.manager)
        with patch('siga_core.views.send_notification_email', return_value=''):
            resp = self.client.post(reverse('central_notificacoes'), {
                'destinatario': self.operator.pk, 'solicitacao': order.pk,
                'tipo': 'TAREFA_OPERACIONAL', 'titulo': 'Entrega Mista', 'mensagem': 'Conferir mesas e toalhas.',
            })
        self.assertRedirects(resp, reverse('central_notificacoes'))
        self.assertTrue(NotificacaoInterna.objects.filter(titulo='Entrega Mista').exists())

        api = APIClient()
        api.force_authenticate(self.operator)
        # Catalogo com incluir_manuais=1 expoe o ativo manual; padrao mantem compatibilidade
        cat_default = api.get(reverse('api_catalogo')).data
        self.assertNotIn('Toalha Branca', {c['nome_classe'] for c in cat_default})
        cat_all = api.get(reverse('api_catalogo') + '?incluir_manuais=1').data
        manual_entry = next((c for c in cat_all if c['nome_classe'] == 'Toalha Branca'), None)
        self.assertIsNotNone(manual_entry)
        self.assertTrue(manual_entry['somente_manual'])

        now = timezone.now().isoformat()
        # Rejeita qtd_detectada_ia > 0 para ativo somente_manual
        r_bad = api.post(reverse('api_sincronizar'), {
            'id': str(uuid4()), 'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{'classe_codigo': 'Toalha Branca', 'qtd_detectada_ia': 2, 'qtd_confirmada_humano': 2}],
        }, format='json')
        self.assertEqual(r_bad.status_code, 422)

        # Envio misto (8 detectaveis + 2 manuais com qtd_detectada_ia=0) aceito como EM_ANALISE
        inv_id = str(uuid4())
        r_ok = api.post(reverse('api_sincronizar'), {
            'id': inv_id, 'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [
                {'classe_codigo': detectavel.codigo_yolo, 'qtd_detectada_ia': 8, 'qtd_confirmada_humano': 8},
                {'classe_codigo': 'Toalha Branca', 'qtd_detectada_ia': 0, 'qtd_confirmada_humano': 2},
            ],
        }, format='json')
        self.assertEqual(r_ok.status_code, 201)
        self.assertEqual(r_ok.data['status'], Inventario.StatusAuditoria.EM_ANALISE)

    def test_standalone_task_sync_and_optional_task_pagination(self):
        company = self.manager.empresa
        asset = self.inventory.itens.get().classe_ativo
        tasks = [
            NotificacaoInterna.objects.create(
                empresa=company, criada_por=self.manager, destinatario=self.operator,
                tipo=NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL,
                titulo=f'Avulsa {i}', mensagem='Conferir pilha no galpão.',
            )
            for i in range(3)
        ]
        api = APIClient()
        api.force_authenticate(self.operator)

        # Lista completa por padrao (compatibilidade) e paginada opcional via ?page & ?page_size
        full = api.get(reverse('api_tarefas'))
        self.assertEqual(full.status_code, 200)
        self.assertIsInstance(full.data, list)
        self.assertGreaterEqual(len(full.data), 3)

        paged = api.get(reverse('api_tarefas') + '?page=1&page_size=2')
        self.assertEqual(paged.status_code, 200)
        self.assertEqual(len(paged.data['results']), 2)
        self.assertEqual(paged.data['page'], 1)
        self.assertEqual(paged.data['page_size'], 2)
        self.assertTrue(paged.data['has_next'])

        # Aceitar tarefa avulsa e enviar inventario sem etapa_locacao
        avulsa = tasks[0]
        self.assertEqual(api.post(reverse('api_tarefa_aceitar', args=[avulsa.pk])).status_code, 200)
        now = timezone.now().isoformat()
        inv_id = str(uuid4())
        resp = api.post(reverse('api_sincronizar'), {
            'id': inv_id, 'tarefa_id': str(avulsa.pk),
            'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{'classe_codigo': asset.codigo_yolo, 'qtd_detectada_ia': 5, 'qtd_confirmada_humano': 5}],
        }, format='json')
        self.assertEqual(resp.status_code, 201)
        inv = Inventario.objects.get(pk=inv_id)
        self.assertEqual(inv.tarefa_id, avulsa.pk)
        self.assertIsNone(inv.solicitacao_id)
        self.assertEqual(inv.etapa_locacao, '')

        # Segundo envio diferente para a mesma tarefa avulsa ativa -> 409
        dup = api.post(reverse('api_sincronizar'), {
            'id': str(uuid4()), 'tarefa_id': str(avulsa.pk),
            'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{'classe_codigo': asset.codigo_yolo, 'qtd_detectada_ia': 5, 'qtd_confirmada_humano': 5}],
        }, format='json')
        self.assertEqual(dup.status_code, 409)

    def test_order_stage_sync_requires_valid_photo_evidence(self):
        import base64

        company = self.manager.empresa
        asset = self.inventory.itens.get().classe_ativo
        today = timezone.localdate()
        order = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Foto Obrigatoria',
            data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order, classe_ativo=asset, quantidade_solicitada=4)
        task = NotificacaoInterna.objects.create(
            empresa=company, criada_por=self.manager, destinatario=self.operator,
            solicitacao=order, tipo=NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL,
            titulo='Entrega Foto', mensagem='Enviar foto da entrega.',
        )
        api = APIClient()
        api.force_authenticate(self.operator)
        self.assertEqual(api.post(reverse('api_tarefa_aceitar', args=[task.pk])).status_code, 200)

        now = timezone.now().isoformat()
        # Sem foto -> 422 recuperavel sem gravar inventario
        sem_foto_id = str(uuid4())
        r_no_photo = api.post(reverse('api_sincronizar'), {
            'id': sem_foto_id, 'tarefa_id': str(task.pk), 'etapa_locacao': 'ENTREGA',
            'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{'classe_codigo': asset.codigo_yolo, 'qtd_detectada_ia': 4, 'qtd_confirmada_humano': 4}],
        }, format='json')
        self.assertEqual(r_no_photo.status_code, 422)
        self.assertIn('foto', r_no_photo.data['detalhes'])
        self.assertFalse(Inventario.objects.filter(pk=sem_foto_id).exists())

        # Com foto valida -> 201
        tiny_gif = (
            b'GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!'
            b'\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00'
            b'\x00\x02\x02D\x01\x00;'
        )
        com_foto_id = str(uuid4())
        r_ok = api.post(reverse('api_sincronizar'), {
            'id': com_foto_id, 'tarefa_id': str(task.pk), 'etapa_locacao': 'ENTREGA',
            'data_hora_inicio': now, 'data_hora_fim': now,
            'itens': [{
                'classe_codigo': asset.codigo_yolo, 'qtd_detectada_ia': 4, 'qtd_confirmada_humano': 4,
                'foto_base64': base64.b64encode(tiny_gif).decode('ascii'),
            }],
        }, format='json')
        self.assertEqual(r_ok.status_code, 201)
        saved_item = ItemInventario.objects.get(inventario_id=com_foto_id)
        if saved_item.foto:
            saved_item.foto.delete(save=False)

    def test_offline_capture_under_previous_rule_version_accepted_as_divergente(self):
        from datetime import datetime

        RegraOperacionalMobile.objects.create(
            empresa=self.manager.empresa,
            tipo_operador_alvo='FUNCIONARIO',
            tolerancia_erro_ia_pct=5,
            limite_edicao_manual_pct=10,
            limite_horario_ativo=True,
            horario_inicio=time(8, 0),
            horario_fim=time(9, 0),
            versao=3,
        )
        asset = self.inventory.itens.get().classe_ativo
        api = APIClient()
        api.force_authenticate(self.operator)
        tz = timezone.get_current_timezone()
        fora_dt = datetime(2026, 12, 8, 12, 0, tzinfo=tz).isoformat()

        # Captura feita offline sob regra v2 (hoje vigente e v3): fora da janela 08-09 e ajuste 20% (>10%)
        inv_id = str(uuid4())
        body = {
            'id': inv_id, 'regra_versao': 2,
            'data_hora_inicio': fora_dt, 'data_hora_fim': fora_dt,
            'itens': [{
                'classe_codigo': asset.codigo_yolo,
                'qtd_detectada_ia': 10,
                'qtd_confirmada_humano': 12,
                'justificativa': 'Contagem feita offline antes da mudança da regra.',
            }],
        }
        r_old = api.post(reverse('api_sincronizar'), body, format='json')
        self.assertEqual(r_old.status_code, 201)
        self.assertEqual(r_old.data['status'], Inventario.StatusAuditoria.DIVERGENTE)
        inv = Inventario.objects.get(pk=inv_id)
        self.assertEqual(inv.regra_snapshot['versao'], 3)
        self.assertEqual(inv.regra_snapshot['regra_versao_captura'], 2)
        self.assertTrue(inv.regra_snapshot['regra_alterada_apos_captura'])
        self.assertEqual(
            inv.regra_snapshot['motivos_divergencia_regra'],
            ['horario_operacional', 'limite_operacional'],
        )

        # Mesma captura declarando regra vigente v3 -> bloqueio estrito 422
        body_v3 = {**body, 'id': str(uuid4()), 'regra_versao': 3}
        self.assertEqual(api.post(reverse('api_sincronizar'), body_v3, format='json').status_code, 422)

    def test_stock_calculation_ignores_other_classes_reservations_and_preserves_rules(self):
        from .stock import physical_stock

        company = self.manager.empresa
        target_asset = self.inventory.itens.get().classe_ativo
        target_asset.estoque_total = 30
        target_asset.save(update_fields=['estoque_total'])
        other_asset = ClasseAtivo.objects.create(
            empresa=company, nome_classe='Cadeira Extra', codigo_yolo='cadeira_extra', estoque_total=500,
        )
        today = timezone.localdate()

        # Reserva + entrega parcial + perda no ativo alvo
        order_target = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Alvo',
            data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order_target, classe_ativo=target_asset, quantidade_solicitada=10)
        ent = Inventario.objects.create(
            empresa=company, usuario=self.operator, solicitacao=order_target,
            etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
            status_auditoria=Inventario.StatusAuditoria.APROVADO,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        ItemInventario.objects.create(inventario=ent, classe_ativo=target_asset, qtd_detectada_ia=10, qtd_confirmada_humano=10)
        dev = Inventario.objects.create(
            empresa=company, usuario=self.operator, solicitacao=order_target,
            etapa_locacao=Inventario.EtapaLocacao.DEVOLUCAO,
            status_auditoria=Inventario.StatusAuditoria.APROVADO,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        ItemInventario.objects.create(
            inventario=dev, classe_ativo=target_asset, qtd_detectada_ia=6, qtd_confirmada_humano=6, qtd_perda=1,
        )

        # Excedente autorizado de classe alvo entregue num pedido que so reservou outra classe
        order_unrequested = SolicitacaoInteresse.objects.create(
            empresa=company, nome_solicitante='Excedente Nao Solicitado',
            data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
            status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
        )
        ItemSolicitacaoInteresse.objects.create(solicitacao=order_unrequested, classe_ativo=other_asset, quantidade_solicitada=5)
        ent_extra = Inventario.objects.create(
            empresa=company, usuario=self.operator, solicitacao=order_unrequested,
            etapa_locacao=Inventario.EtapaLocacao.ENTREGA,
            status_auditoria=Inventario.StatusAuditoria.APROVADO,
            data_hora_inicio=timezone.now(), data_hora_fim=timezone.now(),
        )
        ItemInventario.objects.create(inventario=ent_extra, classe_ativo=target_asset, qtd_detectada_ia=2, qtd_confirmada_humano=2)

        baseline_calc = calculate_stock([target_asset], today, today + timedelta(days=1), company=company)
        baseline_phys = physical_stock([target_asset], company=company)
        # 10 - 6 - 1 = 3 em campo no pedido alvo + 2 excedente nao solicitado = 5 em campo -> 25 disponivel / saldo fisico
        self.assertEqual(baseline_calc[target_asset.pk][0], 25)
        self.assertEqual(baseline_phys[target_asset.pk]['em_campo'], 5)
        self.assertEqual(baseline_phys[target_asset.pk]['saldo_fisico'], 25)

        # Adiciona 200 reservas de outra classe (nao devem alterar resultado nem numero de queries)
        bulk_orders = [
            SolicitacaoInteresse(
                empresa=company, nome_solicitante=f'Outro {i}',
                data_inicio_evento=today, data_fim_evento=today + timedelta(days=1),
                status=SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
            )
            for i in range(200)
        ]
        SolicitacaoInteresse.objects.bulk_create(bulk_orders)
        ItemSolicitacaoInteresse.objects.bulk_create([
            ItemSolicitacaoInteresse(solicitacao=o, classe_ativo=other_asset, quantidade_solicitada=2)
            for o in bulk_orders
        ])

        with self.assertNumQueries(3):
            after_calc = calculate_stock([target_asset], today, today + timedelta(days=1), company=company)
        with self.assertNumQueries(2):
            after_phys = physical_stock([target_asset], company=company)

        self.assertEqual(after_calc, baseline_calc)
        self.assertEqual(after_phys, baseline_phys)
