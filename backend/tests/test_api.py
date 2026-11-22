import base64
from datetime import datetime, time
import json
import tempfile
import uuid
from decimal import Decimal

from django.test import TestCase, Client, override_settings
from django.urls import reverse
from django.utils import timezone
from siga_core.forms import RegraOperacionalForm
from siga_core.models import (
    Empresa,
    Usuario,
    TipoOperador,
    ClasseAtivo,
    RegraOperacionalMobile,
    DispositivoMovel,
    Inventario,
    ItemInventario,
    CATALOGO_INICIAL_ATIVOS,
)

# JPEG 1x1 válido mínimo para testar decode/upload de foto_base64
TINY_JPEG_B64 = base64.b64encode(
    b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x01\x00H\x00H\x00\x00"
    b"\xff\xdb\x00C\x00\x08\x06\x06\x07\x06\x05\x08\x07\x07\x07\t\t"
    b"\x08\n\x0c\x14\r\x0c\x0b\x0b\x0c\x19\x12\x13\x0f\x14\x1d\x1a"
    b"\x1f\x1e\x1d\x1a\x1c\x1c $.' \",#\x1c\x1c(7),01444\x1f'9=82<.342"
    b"\xff\xc0\x00\x0b\x08\x00\x01\x00\x01\x01\x01\x11\x00\xff\xc4"
    b"\x00\x14\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00"
    b"\x00\x00\x00\x00\t\xff\xda\x00\x08\x01\x01\x00\x00?\x00\xd2\xcf \xff\xd9"
).decode("ascii")


def basic_auth_header(username: str, password: str) -> str:
    token = base64.b64encode(f"{username}:{password}".encode("utf-8")).decode("ascii")
    return f"Basic {token}"


class SigaApiTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.empresa = Empresa.objects.create(
            razao_social="Empresa Teste",
            schema_name="tenant_teste",
            subdominio="teste",
        )
        self.gestor = Usuario.objects.create_user(
            username="gestor.teste",
            email="gestor@teste.com",
            password="password",
            empresa=self.empresa,
            tipo_operador=TipoOperador.GESTOR,
        )
        self.operador = Usuario.objects.create_user(
            username="funcionario1",
            email="func1@teste.com",
            password="senha123",
            empresa=self.empresa,
            tipo_operador=TipoOperador.FUNCIONARIO,
        )
        self.regra_func = RegraOperacionalMobile.objects.create(
            empresa=self.empresa,
            tipo_operador_alvo=TipoOperador.FUNCIONARIO,
            limite_edicao_manual_pct=Decimal("20.0"),
            tolerancia_erro_ia_pct=Decimal("10.0"),
            exige_justificativa=True,
            bloquear_excesso_edicao=False,
        )

        for nome, codigo, categoria in CATALOGO_INICIAL_ATIVOS:
            ClasseAtivo.objects.create(
                empresa=self.empresa,
                nome_classe=nome,
                codigo_yolo=codigo,
                categoria=categoria,
            )

        ClasseAtivo.objects.create(
            empresa=self.empresa,
            nome_classe="Grade de Isolamento",
            categoria="Segurança",
            descricao="Grade metálica de contenção",
        )

    def test_catalogo_api_autenticada(self):
        self.client.force_login(self.gestor)
        response = self.client.get(reverse("api_catalogo"))
        self.assertEqual(response.status_code, 200)
        data = response.json()
        codigos = {item["codigo_yolo"] for item in data}
        self.assertIn("grade_de_isolamento", codigos)
        self.assertIn("black_fold_table", codigos)
        self.assertIn("brown_fold_table", codigos)
        self.assertIn("table_joint", codigos)

    def test_sincronizar_classes_ia_gps_e_foto_base64(self):
        with tempfile.TemporaryDirectory() as tmp_media:
            with override_settings(MEDIA_ROOT=tmp_media):
                inv_id = str(uuid.uuid4())
                agora = timezone.now().isoformat()
                payload = {
                    "id": inv_id,
                    "data_hora_inicio": agora,
                    "data_hora_fim": agora,
                    "lat_long": "-23.550520,-46.633308",
                    "itens": [
                        {
                            "classe_codigo": "Black-Fold-Table",
                            "qtd_detectada_ia": 4,
                            "qtd_confirmada_humano": 4,
                            "justificativa": "",
                            "foto_base64": f"data:image/jpeg;base64,{TINY_JPEG_B64}",
                        },
                        {
                            "classe_codigo": "Brown-Fold-Table",
                            "qtd_detectada_ia": 2,
                            "qtd_confirmada_humano": 2,
                            "justificativa": "",
                        },
                        {
                            "classe_codigo": "table_joint",
                            "qtd_detectada_ia": 3,
                            "qtd_confirmada_humano": 3,
                            "justificativa": "",
                        },
                        {
                            "classe_codigo": "Gradil",
                            "qtd_detectada_ia": 5,
                            "qtd_confirmada_humano": 5,
                            "justificativa": "",
                        },
                    ],
                }

                resp = self.client.post(
                    reverse("api_sincronizar"),
                    data=json.dumps(payload),
                    content_type="application/json",
                    HTTP_AUTHORIZATION=basic_auth_header("funcionario1", "senha123"),
                    HTTP_X_DEVICE_UUID="ANDROID-TESTE-01",
                    HTTP_X_DEVICE_MODEL="Moto Test",
                )
                self.assertEqual(resp.status_code, 201, resp.content.decode())
                inv = Inventario.objects.get(id=inv_id)
                self.assertEqual(inv.lat_long, "-23.550520,-46.633308")
                self.assertEqual(inv.status_auditoria, Inventario.StatusAuditoria.EM_ANALISE)
                self.assertEqual(inv.itens.count(), 4)
                item_com_foto = ItemInventario.objects.get(
                    inventario=inv,
                    classe_ativo__codigo_yolo="black_fold_table",
                )
                self.assertTrue(bool(item_com_foto.foto))
                self.assertTrue(item_com_foto.foto.storage.exists(item_com_foto.foto.name))

    def test_trava_opcional_excesso_edicao_e_justificativa(self):
        agora = timezone.now().isoformat()
        auth = basic_auth_header("funcionario1", "senha123")

        def enviar(inv_id, justificativa):
            payload = {
                "id": inv_id,
                "data_hora_inicio": agora,
                "data_hora_fim": agora,
                "lat_long": "",
                "itens": [
                    {
                        "classe_codigo": "Gradil",
                        "qtd_detectada_ia": 10,
                        "qtd_confirmada_humano": 15,  # 50% (> 10% auditoria e > 20% limite)
                        "justificativa": justificativa,
                    }
                ],
            }
            return self.client.post(
                reverse("api_sincronizar"),
                data=json.dumps(payload),
                content_type="application/json",
                HTTP_AUTHORIZATION=auth,
                HTTP_X_DEVICE_UUID="ANDROID-TRAVA-01",
            )

        # 1. Trava desligada (padrão): sem justificativa ainda bloqueia com 422
        resp_sem_just = enviar(str(uuid.uuid4()), "")
        self.assertEqual(resp_sem_just.status_code, 422)
        self.assertIn("justificativa", resp_sem_just.json()["detalhes"])

        # 2. Trava desligada: 50% COM justificativa é aceito e marcado como DIVERGENTE
        id_liberado = str(uuid.uuid4())
        resp_com_just = enviar(id_liberado, "Havia 5 gradis empilhados atras do caminhao")
        self.assertEqual(resp_com_just.status_code, 201, resp_com_just.content.decode())
        self.assertEqual(resp_com_just.json()["status"], Inventario.StatusAuditoria.DIVERGENTE)

        # 3. Gestor ativa a trava opcional via RegraOperacionalMobile
        self.regra_func.bloquear_excesso_edicao = True
        self.regra_func.save(update_fields=["bloquear_excesso_edicao"])

        resp_travado = enviar(str(uuid.uuid4()), "Mesmo com justificativa, trava ligada bloqueia")
        self.assertEqual(resp_travado.status_code, 422)
        self.assertIn("limite_operacional", resp_travado.json()["detalhes"])

    def test_governanca_dispositivo_pendente_aprovacao_api(self):
        agora = timezone.now().isoformat()
        auth = basic_auth_header("funcionario1", "senha123")

        def sync(device_uuid):
            payload = {
                "id": str(uuid.uuid4()),
                "data_hora_inicio": agora,
                "data_hora_fim": agora,
                "lat_long": "",
                "itens": [
                    {
                        "classe_codigo": "Gradil",
                        "qtd_detectada_ia": 5,
                        "qtd_confirmada_humano": 5,
                        "justificativa": "",
                    }
                ],
            }
            return self.client.post(
                reverse("api_sincronizar"),
                data=json.dumps(payload),
                content_type="application/json",
                HTTP_AUTHORIZATION=auth,
                HTTP_X_DEVICE_UUID=device_uuid,
                HTTP_X_DEVICE_MODEL="Celular Demo",
            )

        # 1º aparelho -> nasce AUTORIZADO -> 201
        r1 = sync("DEV-API-01")
        self.assertEqual(r1.status_code, 201)

        # 2º aparelho -> nasce PENDENTE -> 403
        r2 = sync("DEV-API-02")
        self.assertEqual(r2.status_code, 403)
        disp2 = DispositivoMovel.objects.get(uuid_dispositivo="DEV-API-02")
        self.assertEqual(disp2.status_autorizacao, DispositivoMovel.StatusAutorizacao.PENDENTE)

        # Gestor autoriza no Web Admin (/dispositivos/<pk>/status/)
        self.client.force_login(self.gestor)
        r_apr = self.client.post(
            reverse("dispositivo_status", kwargs={"pk": disp2.pk}),
            {"acao": "AUTORIZAR"},
        )
        self.assertEqual(r_apr.status_code, 302)

        # Reenvio após aprovação -> 201 Created
        r2_retry = sync("DEV-API-02")
        self.assertEqual(r2_retry.status_code, 201)

    def test_rbac_web_anti_enumeracao_e_bloqueio_operador(self):
        terceirizado = Usuario.objects.create_user(
            username="operador_ext",
            email="terc1@teste.com",
            password="senha123",
            empresa=self.empresa,
            tipo_operador=TipoOperador.TERCEIRIZADO,
        )

        # Erro padrão para senha errada de gestor
        r_errado = self.client.post(
            reverse("login"),
            {"username": "gestor.teste", "password": "errada"},
        )
        self.assertEqual(r_errado.status_code, 200)
        erros_padrao = list(r_errado.context["form"].non_field_errors())
        self.assertTrue(erros_padrao)

        # Funcionário e Terceirizado recebem exatamente o mesmo erro genérico, sem vazar role/mobile e sem criar dispositivo
        for uname in ("funcionario1", "operador_ext"):
            r_op = self.client.post(
                reverse("login"),
                {"username": uname, "password": "senha123", "device_uuid": f"WEB-{uname.upper()}"},
            )
            self.assertEqual(r_op.status_code, 200)
            erros_op = list(r_op.context["form"].non_field_errors())
            self.assertEqual(erros_op, erros_padrao)
            self.assertNotIn("_auth_user_id", self.client.session)
            erro_lower = " ".join(erros_op).lower()
            self.assertNotIn("funcionário", erro_lower)
            self.assertNotIn("terceirizado", erro_lower)
            self.assertNotIn("mobile", erro_lower)
            self.assertNotIn("permissão", erro_lower)
        self.assertFalse(DispositivoMovel.objects.filter(uuid_dispositivo__startswith="WEB-").exists())

        # Mesmo forçando sessão, operador é deslogado e redirecionado nas views web
        for user_obj in (self.operador, terceirizado):
            for url_name in ("dashboard", "inventario_list", "regras_config", "inventario_status_json"):
                self.client.force_login(user_obj)
                resp = self.client.get(reverse(url_name))
                self.assertEqual(resp.status_code, 302)
                self.assertIn(reverse("login"), resp["Location"])
                self.assertNotIn("_auth_user_id", self.client.session)

        # Gestor acessa o painel web normalmente e vê regra dinâmica + status JSON
        self.regra_func.tolerancia_erro_ia_pct = Decimal("15.0")
        self.regra_func.limite_edicao_manual_pct = Decimal("35.0")
        self.regra_func.horario_inicio = time(8, 0)
        self.regra_func.horario_fim = time(18, 0)
        self.regra_func.save()

        r_gestor = self.client.post(
            reverse("login"),
            {"username": "gestor.teste", "password": "password", "device_uuid": "WEB-GESTOR-01"},
        )
        self.assertEqual(r_gestor.status_code, 302)
        r_dash = self.client.get(reverse("dashboard"))
        self.assertEqual(r_dash.status_code, 200)
        dash_html = r_dash.content.decode("utf-8")
        self.assertTrue("15,0%" in dash_html or "15.0%" in dash_html)
        self.assertTrue("35,0%" in dash_html or "35.0%" in dash_html)
        self.assertIn("08:00 às 18:00", dash_html)

        r_status = self.client.get(reverse("inventario_status_json"))
        self.assertEqual(r_status.status_code, 200)
        self.assertEqual(r_status.json(), {"total": 0, "ultimo_id": ""})

    def test_regra_operacional_form_validacao_horario_e_versao(self):
        # Apenas horário inicial sem horário limite deve falhar
        f_meio = RegraOperacionalForm(
            data={
                "tolerancia_erro_ia_pct": "10.0",
                "limite_edicao_manual_pct": "20.0",
                "exige_justificativa": "on",
                "horario_inicio": "08:00",
                "horario_fim": "",
            },
            instance=self.regra_func,
        )
        self.assertFalse(f_meio.is_valid())
        self.assertIn("horario_fim", f_meio.errors)

        # Horário inicial igual ao limite deve falhar
        f_igual = RegraOperacionalForm(
            data={
                "tolerancia_erro_ia_pct": "10.0",
                "limite_edicao_manual_pct": "20.0",
                "exige_justificativa": "on",
                "horario_inicio": "08:00",
                "horario_fim": "08:00",
            },
            instance=self.regra_func,
        )
        self.assertFalse(f_igual.is_valid())
        self.assertIn("horario_fim", f_igual.errors)

        # Turno noturno válido (22:00 às 06:00) + incremento de versão via POST
        self.client.force_login(self.gestor)
        versao_antes = self.regra_func.versao
        resp = self.client.post(
            reverse("regras_config"),
            {
                "func-tolerancia_erro_ia_pct": "12.5",
                "func-limite_edicao_manual_pct": "25.0",
                "func-exige_justificativa": "on",
                "func-horario_inicio": "22:00",
                "func-horario_fim": "06:00",
                "terc-tolerancia_erro_ia_pct": "8.0",
                "terc-limite_edicao_manual_pct": "5.0",
                "terc-exige_justificativa": "on",
                "terc-horario_inicio": "07:00",
                "terc-horario_fim": "19:00",
            },
        )
        self.assertEqual(resp.status_code, 302)
        self.regra_func.refresh_from_db()
        self.assertEqual(self.regra_func.versao, versao_antes + 1)
        self.assertEqual(self.regra_func.horario_inicio, time(22, 0))
        self.assertEqual(self.regra_func.horario_fim, time(6, 0))

    def test_api_login_e_regras_retornam_regra_operacional(self):
        self.regra_func.tolerancia_erro_ia_pct = Decimal("14.0")
        self.regra_func.limite_edicao_manual_pct = Decimal("30.0")
        self.regra_func.bloquear_excesso_edicao = True
        self.regra_func.horario_inicio = time(8, 0)
        self.regra_func.horario_fim = time(18, 0)
        self.regra_func.versao = 4
        self.regra_func.save()

        r_login = self.client.post(
            reverse("api_login"),
            data=json.dumps({"username": "funcionario1", "password": "senha123"}),
            content_type="application/json",
            HTTP_X_DEVICE_UUID="DEV-REGRA-01",
            HTTP_X_DEVICE_MODEL="Moto Edge",
        )
        self.assertEqual(r_login.status_code, 200)
        regra_login = r_login.json()["regra_operacional"]
        self.assertEqual(regra_login["tolerancia_erro_ia_pct"], 14.0)
        self.assertEqual(regra_login["limite_edicao_manual_pct"], 30.0)
        self.assertTrue(regra_login["bloquear_excesso_edicao"])
        self.assertEqual(regra_login["horario_inicio"], "08:00")
        self.assertEqual(regra_login["horario_fim"], "18:00")
        self.assertEqual(regra_login["versao"], 4)

        r_regras = self.client.get(
            reverse("api_regras"),
            HTTP_AUTHORIZATION=basic_auth_header("funcionario1", "senha123"),
            HTTP_X_DEVICE_UUID="DEV-REGRA-01",
        )
        self.assertEqual(r_regras.status_code, 200)
        data_regras = r_regras.json()
        self.assertEqual(data_regras["versao"], 4)
        self.assertEqual(data_regras["tolerancia_erro_ia_pct"], 14.0)
        self.assertIn("servidor_hora_local", data_regras)

    def test_api_sincronizar_valida_janela_horario_diurna_e_noturna(self):
        auth = basic_auth_header("funcionario1", "senha123")
        tz = timezone.get_current_timezone()

        def enviar_no_horario(hora: int, minuto: int):
            dt_local = timezone.make_aware(datetime(2026, 11, 21, hora, minuto), tz)
            payload = {
                "id": str(uuid.uuid4()),
                "data_hora_inicio": dt_local.isoformat(),
                "data_hora_fim": dt_local.isoformat(),
                "lat_long": "",
                "itens": [
                    {
                        "classe_codigo": "Gradil",
                        "qtd_detectada_ia": 5,
                        "qtd_confirmada_humano": 5,
                        "justificativa": "",
                    }
                ],
            }
            return self.client.post(
                reverse("api_sincronizar"),
                data=json.dumps(payload),
                content_type="application/json",
                HTTP_AUTHORIZATION=auth,
                HTTP_X_DEVICE_UUID="DEV-HORARIO-01",
            )

        # Janela diurna 08:00 - 18:00
        self.regra_func.horario_inicio = time(8, 0)
        self.regra_func.horario_fim = time(18, 0)
        self.regra_func.save()

        self.assertEqual(enviar_no_horario(10, 0).status_code, 201)
        r_fora = enviar_no_horario(21, 0)
        self.assertEqual(r_fora.status_code, 422)
        self.assertIn("horario_operacional", r_fora.json()["detalhes"])
        self.assertIsNotNone(r_fora.json()["regra_operacional"])

        # Janela noturna 22:00 - 06:00
        self.regra_func.horario_inicio = time(22, 0)
        self.regra_func.horario_fim = time(6, 0)
        self.regra_func.save()

        self.assertEqual(enviar_no_horario(23, 30).status_code, 201)
        self.assertEqual(enviar_no_horario(2, 15).status_code, 201)
        r_meio_dia = enviar_no_horario(12, 0)
        self.assertEqual(r_meio_dia.status_code, 422)
        self.assertIn("horario_operacional", r_meio_dia.json()["detalhes"])
