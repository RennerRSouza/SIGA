import {open} from '@op-engineering/op-sqlite';

// Migrations versionadas: adicione novas entradas; NUNCA edite as antigas.
const MIGRATIONS: string[] = [
  // Versão 1: Tabela inicial
  `CREATE TABLE contagens (
     id TEXT PRIMARY KEY,
     image_uri TEXT NOT NULL,
     total_detectado INTEGER NOT NULL,
     total_confirmado INTEGER NOT NULL,
     por_classe TEXT NOT NULL,
     modelo_versao TEXT NOT NULL,
     criado_em INTEGER NOT NULL,
     sincronizado INTEGER NOT NULL DEFAULT 0
   )`,
  // Versão 2: Suporte a justificativa de divergência da IA (Integração SIGA Django)
  `ALTER TABLE contagens ADD COLUMN justificativa TEXT;`,
  // Versão 3: Adição da telemetria de sensores (Ângulo da Câmera)
  `ALTER TABLE contagens ADD COLUMN camera_pitch REAL;`,
  // Versão 4: Adição da telemetria de sensores (Roll da Câmera)
  `ALTER TABLE contagens ADD COLUMN camera_roll REAL;`,
  // Novas versões para Localização
  `ALTER TABLE contagens ADD COLUMN latitude REAL;`,
  `ALTER TABLE contagens ADD COLUMN longitude REAL;`,
  `ALTER TABLE contagens ADD COLUMN endereco TEXT;`,
  // Versão 7: Configuração dinâmica do servidor e credenciais para apresentação
  `CREATE TABLE IF NOT EXISTS app_config (
     chave TEXT PRIMARY KEY,
     valor TEXT NOT NULL
   );`,
  // Preserva as contagens originais e acrescenta as quantidades corrigidas.
  `ALTER TABLE contagens ADD COLUMN por_classe_confirmada TEXT;`,
  `ALTER TABLE contagens ADD COLUMN evidencia TEXT;`,
  `ALTER TABLE contagens ADD COLUMN estado_envio TEXT;`,
  `ALTER TABLE contagens ADD COLUMN escopo TEXT NOT NULL DEFAULT 'legado';`,
  `ALTER TABLE contagens ADD COLUMN recibo TEXT;`,
  `ALTER TABLE contagens ADD COLUMN falha_envio TEXT;`,
];

export const db = open({name: 'contador.db'});

export async function runMigrations(): Promise<void> {
  await db.transaction(async tx => {
    const res = await tx.execute('PRAGMA user_version');
    const rows = Array.isArray(res.rows) ? res.rows : (res.rows as {_array?: typeof res.rows})?._array ?? [];
    let version = Number(rows[0]?.user_version ?? 0);
    while (version < MIGRATIONS.length) {
      await tx.execute(MIGRATIONS[version]);
      version += 1;
      await tx.execute(`PRAGMA user_version = ${version}`);
    }
  });
}
