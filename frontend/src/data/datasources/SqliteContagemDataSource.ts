import {db} from '../../core/database/database';
import {ContagemRow} from '../models/ContagemDto';

export type ResumoLegado = Pick<ContagemRow, 'id' | 'criado_em' | 'total_confirmado' | 'sincronizado'>;

export class SqliteContagemDataSource {
  async listarResumosLegados(): Promise<ResumoLegado[]> {
    const res = await db.execute(
      "SELECT id, criado_em, total_confirmado, sincronizado FROM contagens WHERE escopo = 'legado' ORDER BY criado_em DESC",
    );
    return res.rows as unknown as ResumoLegado[];
  }

  async insert(r: ContagemRow, escopo = 'legado'): Promise<void> {
    await db.execute(
      `INSERT OR REPLACE INTO contagens
       (id, image_uri, total_detectado, total_confirmado, por_classe, modelo_versao, criado_em, sincronizado, justificativa, camera_pitch, camera_roll, latitude, longitude, endereco, por_classe_confirmada, evidencia, estado_envio, escopo)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        r.id,
        r.image_uri,
        r.total_detectado,
        r.total_confirmado,
        r.por_classe,
        r.modelo_versao,
        r.criado_em,
        r.sincronizado,
        r.justificativa ?? null,
        r.camera_pitch ?? null,
        r.camera_roll ?? null,
        r.latitude ?? null,
        r.longitude ?? null,
        r.endereco ?? null,
        r.por_classe_confirmada ?? null,
        r.evidencia ?? null,
        r.estado_envio ?? null,
        escopo,
      ],
    );
  }

  async selectAll(escopo = 'legado'): Promise<ContagemRow[]> {
    const res: any = await db.execute('SELECT * FROM contagens WHERE escopo = ? ORDER BY criado_em DESC', [escopo]);
    return Array.isArray(res.rows) ? res.rows : res.rows?._array ?? [];
  }

  async selectPendentes(escopo = 'legado'): Promise<ContagemRow[]> {
    const res: any = await db.execute("SELECT * FROM contagens WHERE escopo = ? AND sincronizado = 0 AND COALESCE(estado_envio, 'incerto') <> 'revogado' ORDER BY criado_em ASC", [escopo]);
    return Array.isArray(res.rows) ? res.rows : res.rows?._array ?? [];
  }

  async registrarRecibo(recibo: NonNullable<import('../../domain/entities/Contagem').Contagem['recibo']>): Promise<void> {
    const revogado = recibo.status === 'REVOGADO';
    await db.execute("UPDATE contagens SET falha_envio = NULL, recibo = ?, estado_envio = ?, sincronizado = ? WHERE id = ? AND (COALESCE(estado_envio, '') <> 'revogado' OR ? = 1)",
      [JSON.stringify(recibo), revogado ? 'revogado' : 'enviado', revogado ? 0 : 1, recibo.id, revogado ? 1 : 0]);
  }

  async marcarSincronizado(id: string): Promise<void> {
    await this.atualizarEnvio(id, 'enviado');
  }

  async atualizarEnvio(id: string, estado: NonNullable<ContagemRow['estado_envio']>, falha: string | null = null): Promise<void> {
    await db.execute('UPDATE contagens SET estado_envio = ?, sincronizado = ?, falha_envio = ? WHERE id = ?',
      [estado, estado === 'enviado' ? 1 : 0, falha, id]);
  }

  async iniciarEnvio(id: string, escopo = 'legado'): Promise<boolean> {
    const res = await db.execute(
      "UPDATE contagens SET estado_envio = 'incerto' WHERE id = ? AND escopo = ? AND sincronizado = 0 AND COALESCE(estado_envio, 'incerto') IN ('pendente', 'incerto')",
      [id, escopo],
    );
    return res.rowsAffected === 1;
  }

  async excluirPendente(id: string, escopo = 'legado'): Promise<boolean> {
    const res = await db.execute("DELETE FROM contagens WHERE id = ? AND escopo = ? AND estado_envio = 'pendente' AND sincronizado = 0", [id, escopo]);
    return res.rowsAffected === 1;
  }
}
