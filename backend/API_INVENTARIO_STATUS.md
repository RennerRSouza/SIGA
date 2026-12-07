# Consulta de inventário (SIGA-143)

`GET /api/inventarios/<uuid>/` usa a autenticação móvel existente,
incluindo as regras do dispositivo. Somente o operador dono do lote na
mesma empresa pode consultá-lo.

```json
{
  "id": "dbdde3ce-2afa-4ffb-be4e-a3cb9e93e280",
  "recebido": true,
  "status": "EM_ANALISE",
  "etapa_locacao": "ENTREGA",
  "pode_revogar": true,
  "pode_nova_tentativa": false
}
```

- HTTP 200 confirma persistência. HTTP 404 indica lote ausente ou fora do
  escopo. Após timeout, consulte com o UUID original. Quando o lote está
  ausente e a sessão foi confirmada, repita o envio com o mesmo UUID.
- `etapa_locacao` vale `ENTREGA`, `DEVOLUCAO` ou `null`.
- Uma nova tentativa após rejeição ou revogação exige um novo UUID.
  Os indicadores refletem as condições atuais. O servidor revalida ações
  no POST e pode retornar 409 por mudança de estado ou conflito de etapa.
- O texto livre do parecer fica pendente de decisão de produto. O status
  já informa se o lote foi aprovado, rejeitado ou revogado.
- A consulta não altera dados nem o contrato de `POST /api/sincronizar/`.
