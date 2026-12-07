# EP08 · Validação funcional Android

## Revisões e ambiente

- Mobile `feat/demo-release` em `8194116`. Django `epic/siga-web-admin` em `887f6f4`.
- Emulador Android API 37, x86_64. Dados e servidor Django exclusivos de QA, com SQLite isolado.
- Release compilado com `gradlew.bat --offline :app:assembleRelease -PreactNativeArchitectures=x86_64`. APK `com.siga.app` 0.6.7 (10), assinatura v2 verificada e SHA-256 `7728e8d4717a7a198a9adda739ba0932d93da9e8a03d4136eb06e9342ca9ef13`.
- O teste autenticado usou APK de QA `bfc15b6`, compilado com HTTP local e depuração apenas na cópia isolada. SHA-256 `fd88abfb6c0245eedfa0c3192b08c77410f57305c0427b36305c4c0a5a20d805`.

## Resultados

- **Atualização do app.** `adb install -r` da revisão `03d8971` preservou uma contagem de Bistrô Preto criada na Demo anterior.
- **Migração SQLite.** O Android abriu um banco sintético em `user_version=1` e exibiu no arquivo local dois registros, 37 itens com envio registrado e 52 itens sem envio confirmado. O teste Jest também verifica a exclusão desses registros da fila empresarial.
- **Tarefas.** Login, aparelho autorizado, tarefas aberta e direta e retirada já atribuída apareceram no Android. O concorrente recebeu 200 e a tentativa pelo app recebeu 409. A lista foi recarregada. A correção de data civil observada nesse teste está em `8194116`, com regressão no Jest.
- **Imagem e busca.** A câmera nativa capturou e devolveu a imagem à prévia. A galeria abriu o seletor do Android, devolveu a imagem à prévia e avançou para seleção de objetos. A busca parcial por código ignorou maiúsculas e minúsculas.
- **Retirada offline.** A análise de Gradil foi concluída em campo. O modo avião deixou o lote pendente. O Histórico recuperou o registro após `adb shell am force-stop` e registrou a política local v8. O reenvio por lote após reconexão retornou 201 e o app exibiu `Enviado` e `Auditoria · Em análise`. O Django registrou um único inventário `DEVOLUCAO` para a retirada testada.
- **Mídia e revogação.** A auditoria de gestor incluiu a URL da foto. O GET autenticado devolveu 200, `image/jpeg` e 22.875 bytes. A revogação acionada pelo app exibiu `Desincronizado` e `Auditoria · Revogado`.
- **Automação local.** TypeScript passou. Jest passou com 28 suítes e 167 testes, incluindo a correção de data. Cinco testes de contrato Django passaram. O lint dos arquivos da EP08 passou. O lint geral apontou a função preexistente `buildPairedTableObjects` sem uso em `tableRowFilter.ts`.

**Entrega vinculada.** O operador aceitou a tarefa direta, capturou, analisou e enviou uma entrega. Django respondeu 201 e vinculou o inventário ao pedido como ENTREGA. O Histórico exibiu Em análise. Uma nova captura para a mesma etapa foi bloqueada com indicação do lote aguardando parecer.

## Pendências da homologação

- SIGA-138 permanece em andamento. Faltam aparelho físico, EXIF, retorno de parecer após reconexão e os ramos condicionados a decisões de produto e ao épico Web.
- A precisão da IA e o alinhamento visual das marcações não foram avaliados nessa rodada. A foto verificada veio de uma contagem com zero detecções.
