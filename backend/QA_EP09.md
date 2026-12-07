# Homologação da EP09 (SIGA-148)

Use uma instância PostgreSQL descartável com permissão de criar o banco de teste
do Django. Configure `DB_ENGINE=postgresql`, `DB_HOST`, `DB_PORT`,
`DB_NAME`, `DB_USER` e `DB_PASSWORD` para essa instância. Use uma
`SECRET_KEY` de teste, mídia temporária e notificações simuladas.

Execute `python manage.py check`, `python manage.py makemigrations --check
--dry-run` e `python manage.py test`. Registre o SHA local, a versão do
PostgreSQL, migrations aplicadas e os resultados por cenário.

| Cenário | Resultado esperado |
| --- | --- |
| Dois pedidos disputam a última reserva | Um único pedido aprovado |
| Dois gestores avaliam o mesmo lote | Um único parecer definitivo e uma movimentação |
| Dois operadores aceitam a mesma tarefa | Um aceite, um conflito |
| Dois cadastros consomem um convite | Um único usuário criado |
| Reenvio após timeout | Mesmo UUID e nenhuma duplicação |
| Entrega, retirada, excedente e perda | Quantidades e parecer coerentes com a política aprovada |
| Evidência inválida e reenvio | Erro recuperável e mídia anterior preservada |
| Empresa ou operador diferente | Acesso ao lote negado |

Na homologação com o APK (SIGA-138), registrar também SHA do ambiente
Render, migrations, resultado autenticado e divergências do contrato.
