# API Mobile: tarefas de campo

Os endpoints usam a autenticação já configurada para a API mobile (`Authorization: Basic ...`) e aceitam os headers `X-Device-UUID` e `X-Device-Model`. As respostas só incluem dados da empresa do usuário autenticado. Um dispositivo bloqueado ou pendente recebe HTTP 403.

## Listar tarefas

`GET /api/tarefas/`

Retorna uma lista JSON sem envelope de paginação. Inclui tarefas abertas da equipe, tarefas não aceitas atribuídas ao usuário e tarefas aceitas pelo próprio usuário. Tarefas atribuídas a outra pessoa ou aceitas por outra pessoa não são listadas.

```json
[
  {
    "id": "uuid",
    "titulo": "Conferir entrega",
    "mensagem": "Validar os itens no local.",
    "aberta": true,
    "aceita_em": null,
    "solicitacao": {
      "id": "uuid",
      "cliente": "Cliente",
      "endereco": "Rua Exemplo, 100",
      "cep": "01000-000",
      "inicio": "2026-12-10",
      "fim": "2026-12-12",
      "itens": ["10x Mesa Bistrô"]
    }
  }
]
```

`solicitacao` pode ser `null`. `aberta` é `true` apenas quando a tarefa não tem destinatário e ainda não foi aceita.

## Aceitar tarefa

`POST /api/tarefas/<uuid>/aceitar/`

Não requer body. A aceitação é feita por atualização condicional atômica: somente um operador pode aceitar uma tarefa disponível.

- `200`: `{"aceita_em": "<timestamp ISO-8601>"}`
- `404`: tarefa inexistente, de outra empresa ou atribuída a outro usuário.
- `409`: a tarefa já foi aceita por outro operador ou não está mais disponível.
- `400`: usuário sem empresa ou dispositivo não validável.
- `403`: dispositivo bloqueado ou pendente de homologação.
