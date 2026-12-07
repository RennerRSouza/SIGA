# Consulta de inventário (SIGA-143)

`GET /api/inventarios/<uuid>/` usa a autenticação móvel existente,
incluindo as regras do dispositivo. Somente o operador dono do lote na
mesma empresa pode consultá-lo.

```json
{
  "id": "dbdde3ce-2afa-4ffb-be4e-a3cb9e93e280",
  "recebido": true,
  "status": "APROVADO",
  "etapa_locacao": "ENTREGA",
  "pode_revogar": false,
  "pode_nova_tentativa": false,
  "parecer": "Contagem conferida com as fotos do evento.",
  "parecer_em": "2026-12-07T02:20:00-04:00",
  "auditor": "Gestor SIGA"
}
```

- HTTP 200 confirma persistência. HTTP 404 indica lote ausente ou fora do
  escopo. Após timeout, consulte com o UUID original. Quando o lote está
  ausente e a sessão foi confirmada, repita o envio com o mesmo UUID.
- `etapa_locacao` vale `ENTREGA`, `DEVOLUCAO` ou `null`.
- Uma nova tentativa após rejeição ou revogação exige um novo UUID.
  Os indicadores refletem as condições atuais (incluindo saldo pendente
  em campo para devoluções parciais). O servidor revalida ações
  no POST e pode retornar 409 por mudança de estado ou conflito de etapa.
- `parecer`, `parecer_em` e `auditor` refletem o parecer mais recente do
  gestor e são expostos exclusivamente ao operador dono do lote na mesma
  empresa (`null` enquanto o lote não tiver parecer registrado).
- A consulta não altera dados nem o contrato de `POST /api/sincronizar/`.
