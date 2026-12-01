# Teste local de notificações

Use o perfil local `config.settings_notification_demo` com dados fictícios. Ele usa um banco SQLite separado e registra as mensagens na caixa de saída em `/notificacoes/`. Os provedores externos não recebem chamadas.

No PowerShell, dentro de `SIGA-web-integracao/backend`:

```powershell
$env:DJANGO_SETTINGS_MODULE = 'config.settings_notification_demo'
$env:SECRET_KEY = 'siga-local-notification-demo'
$env:SIGA_DEMO_PASSWORD_A = 'Siga-Treino-A-47w2'
$env:SIGA_DEMO_PASSWORD_B = 'Siga-Treino-B-86k5'
$python = '../../APP/backend/venv/Scripts/python.exe'
& $python manage.py migrate
& $python manage.py seed_web_demo
& $python manage.py shell -c "from siga_core.models import ClasseAtivo, Usuario; Usuario.objects.filter(username='demo.gestor.a').update(email='gestor-a@example.test'); ClasseAtivo.objects.filter(empresa__subdominio='siga-web-demo-a', estoque_total__isnull=True).update(estoque_total=100)"
& $python manage.py runserver 127.0.0.1:8001 --noreload
```

1. Abra [Notificações](http://127.0.0.1:8001/notificacoes/), entre como `demo.gestor.a` e clique em **Gerar resumo executivo**. Abra a mensagem na caixa de saída e confira o conteúdo e o destinatário.
2. Em uma janela sem login, abra a [vitrine da empresa A](http://127.0.0.1:8001/portal/siga-web-demo-a/) e envie uma solicitação fictícia para datas futuras, com um e-mail de teste e um telefone fictício. Selecione os canais que quer testar.
3. Em [Solicitações](http://127.0.0.1:8001/solicitacoes/), aprove o pedido e marque a entrega como **a caminho**. Volte à caixa de saída e confira que só os canais selecionados aparecem. Repita com ambos desmarcados e confirme que nenhuma mensagem foi registrada para o segundo pedido.
4. Entre como `demo.gestor.b` com a segunda senha e confirme que as mensagens da empresa A não aparecem.

O painel também oferece um teste separado das opções do bot em `/notificacoes/`. Ele mostra a resposta de triagem na própria página.
