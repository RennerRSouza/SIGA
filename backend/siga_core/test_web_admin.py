from base64 import b64encode
from io import BytesIO
import json
from tempfile import TemporaryDirectory
from datetime import time, timedelta
from unittest.mock import patch
from uuid import uuid4

from django.core.files.base import ContentFile
from django.core.management import call_command
from django.test import Client, RequestFactory, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient
from PIL import Image

from .models import (
    ClasseAtivo, DispositivoMovel, Empresa, HistoricoEvento, Inventario, ItemInventario, ItemSolicitacaoInteresse,
    LogAuditoria, NotificacaoInterna, RegraOperacionalMobile, SolicitacaoInteresse, Usuario,
)
from .forms import RegraOperacionalForm
from .notification_email import send_customer_update, send_notification_email
from .stock import calculate_stock
from .views import mobile_policy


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
        self.assertEqual(retry.status_code, 201)
        self.assertEqual(retry.data['status'], Inventario.StatusAuditoria.APROVADO)
        self.assertEqual(inventory.itens.count(), 1)
        self.assertTrue(ClasseAtivo.objects.filter(empresa=self.other_manager.empresa, codigo_yolo='gradil').exists())
        client.force_authenticate(self.other_manager)
        self.assertEqual(client.post(url, data, format='json').status_code, 404)
        inventory.refresh_from_db()
        self.assertEqual(inventory.empresa_id, self.manager.empresa_id)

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

        client.force_authenticate(self.other_manager)
        self.assertEqual(client.get(reverse('api_regras'), **device).status_code, 403)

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
        self.assertContains(self.client.get(reverse('central_notificacoes')), 'Cliente teste')

        self.client.force_login(self.manager)
        data = {'acao': 'APROVAR', 'parecer': 'Conferido', 'solicitacao': order.pk}
        self.client.post(self.audit_url, {**data, 'etapa_locacao': 'DEVOLUCAO'})
        self.inventory.refresh_from_db()
        self.assertIsNone(self.inventory.solicitacao_id)
        self.client.post(self.audit_url, {**data, 'etapa_locacao': 'ENTREGA'})
        self.inventory.refresh_from_db()
        self.assertEqual(self.inventory.etapa_locacao, 'ENTREGA')
        now = timezone.now()
        returned = Inventario.objects.create(
            empresa=company, usuario=self.manager, data_hora_inicio=now, data_hora_fim=now,
        )
        ItemInventario.objects.create(
            inventario=returned, classe_ativo=asset, qtd_detectada_ia=8, qtd_confirmada_humano=8,
        )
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
            send_customer_update(order, self.manager)
            send.assert_called_once()
        payload = json.loads(send.call_args.args[0].data)
        self.assertEqual(payload['to'], ['cliente@example.com'])
        event = HistoricoEvento.objects.get(solicitacao_vinculada=order)
        self.assertEqual(event.canal, HistoricoEvento.CanalComunicacao.EMAIL)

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
        self.assertEqual(session.get(reverse('dashboard')).status_code, 200)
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
