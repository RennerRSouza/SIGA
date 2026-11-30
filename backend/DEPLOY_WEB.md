# SIGA Web Admin

O repositório é `RennerRSouza/SIGA`. A alteração parte de `epic/siga-web-admin` e segue para revisão na branch `feat/api-web-admin`.

## Contrato web

- O navegador usa sessão Django e envia o token CSRF nos formulários. Ativos e inventários são consultados na empresa da sessão. Gestores mantêm catálogo, regras, usuários e dispositivos e submetem o parecer de auditoria.
- `GET /inventarios/` aceita `status`, `q` (operador, lote, dispositivo ou ativo), `inicio` e `fim` em YYYY-MM-DD e `page`. As datas são inclusivas e filtram o horário de término no fuso configurado no Django.
- `POST /inventarios/<uuid>/` recebe `acao` (`APROVAR` ou `REJEITAR`) e `parecer`. Um lote concluído mantém seu parecer. Fotos de contagem exigem uma sessão da empresa. Fotos de catálogo exibidas na vitrine pública têm uma rota própria.
- O Blueprint habilita o cadastro público de empresa com gestor e as rotas mobile `/api/login/`, `/api/catalogo/`, `/api/regras/` e `/api/sincronizar/`. Use a URL HTTPS do serviço no campo Servidor do aplicativo. Catálogo, regras e sincronização exigem autenticação e identificação de dispositivo. O webhook de WhatsApp é configurado separadamente.
- A sincronização aceita fotos em Base64 de até 5 MB e mantém o lote original quando recebe novamente o mesmo ID do mesmo operador. A primeira gravação e o reenvio bem-sucedido retornam 201. IDs de outros operadores retornam 404.

## Demonstração

1. Crie um projeto Neon Free com um banco vazio. Crie um Blueprint no Render Free a partir do repo SIGA e da branch `feat/api-web-admin`. Após revisão e merge, selecione a épica como origem da publicação definitiva.
2. Preencha `DATABASE_URL` com a conexão direta do Neon. Configure duas senhas fictícias diferentes de pelo menos 12 caracteres em `SIGA_DEMO_PASSWORD_A` e `SIGA_DEMO_PASSWORD_B`. O Render gera `SECRET_KEY`. A inicialização aplica migrações e carrega a demo quando essas senhas estão definidas.
3. Confirme `GET /healthz/` e entre como `demo.gestor.a` e `demo.gestor.b`. Filtre um inventário, registre um parecer e confirme que a segunda empresa recebe 404 no detalhe do lote. Reinicie o serviço e confirme que o parecer persiste. A homologação existente continua válida para o segundo dispositivo.

O banco fica no Neon. A mídia gravada localmente no Render Free pode desaparecer após reinício. Para uso com dados reais, configure armazenamento persistente e teste backup e restauração antes de aceitar uploads.

## Notificações e estoque

- Configure `RESEND_API_KEY` e `SIGA_EMAIL_FROM` no ambiente do Render. Use um remetente verificado no Resend. Atribuições diretas enviam o pedido ao responsável quando vinculado. O gestor pode gerar e enviar o resumo atual pelo mural. A trilha registra quando o provedor aceita a mensagem ou quando não confirma o envio.
- O futuro cliente mobile pode consultar `GET /api/tarefas/` e aceitar pelo `POST /api/tarefas/<uuid>/aceitar/`. Tarefas abertas aparecem para a equipe elegível e deixam de aparecer para outros operadores após o primeiro aceite. O gestor que criou a tarefa recebe um aviso interno e um e-mail quando configurado.
- O cliente pode autorizar e-mail, WhatsApp ou ambos na solicitação. A mudança para “a caminho” e a conclusão por inventário disparam atualizações para os canais selecionados. Para WhatsApp, configure `SIGA_WHATSAPP_TOKEN`, `SIGA_WHATSAPP_PHONE_ID`, `SIGA_WHATSAPP_API_VERSION` e `SIGA_WHATSAPP_STATUS_TEMPLATE`. O nome deve apontar para um modelo aprovado em pt-BR com dois parâmetros de corpo, protocolo e situação, nessa ordem.
- O gestor informa o estoque total por classe de ativo. Pedidos com viabilidade aprovada ou proposta enviada reservam unidades para as datas do evento. Para registrar a movimentação, aprove em Inventários uma contagem de entrega e depois outra de retirada, ambas vinculadas ao mesmo pedido. A retirada aprovada libera a reserva. Uma entrega atrasada para retirada continua reservada até o registro da retirada.
- Um estoque em branco aparece como “A consultar”. A vitrine mostra disponibilidade prevista e a reserva só ocorre na aprovação pelo gestor.
