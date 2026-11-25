import {calcularEscalaProfundidade3D} from '../src/core/ai/markerScale';
import {
  DEFAULT_ROW_FILTER_CONFIG,
  estimarOrientacaoDominante,
  filtrarEParearDeteccoes,
  filtrarEParearDeteccoesComDiagnostico,
  identificarFilasTableJoint,
  parearFilasDeMesas,
} from '../src/core/ai/tableRowFilter';
import {Detection} from '../src/domain/entities/Detection';

const makeDet = (
  cx: number,
  cy: number,
  label = 'table_joint',
  score = 0.9,
  size = 0.02,
): Detection => ({
  box: {x: cx - size / 2, y: cy - size / 2, width: size, height: size},
  score,
  classId: label === 'table_joint' ? 3 : label === 'Black-Fold-Table' ? 0 : 2,
  label,
});

describe('tableRowFilter (filas, profundidade 3D e pareamento)', () => {
  it('elimina marcações repetidas na mesma fila e pareia filas verticais afuniladas no topo', () => {
    const pitch = 75;
    // Simula 5 mesas empilhadas verticalmente com afunilamento natural de largura e passo no topo
    const dets: Detection[] = [];
    const ys = [0.88, 0.76, 0.65, 0.56, 0.48];
    const halfWidthBase = 0.075; // largura total na base = 0.15

    for (const y of ys) {
      const s = calcularEscalaProfundidade3D(y, pitch);
      const hw = halfWidthBase * s;
      dets.push(makeDet(0.5 - hw, y, 'table_joint', 0.92));
      dets.push(makeDet(0.5 + hw, y, 'table_joint', 0.91));
    }
    // Marcação duplicada na mesma junta da base esquerda
    dets.push(makeDet(0.5 - halfWidthBase * calcularEscalaProfundidade3D(0.88, pitch), 0.876, 'table_joint', 0.6));

    const result = filtrarEParearDeteccoes(dets, {cameraPitch: pitch});
    expect(result).toHaveLength(5);

    for (let i = 0; i < result.length; i++) {
      const cx = result[i].box.x + result[i].box.width / 2;
      expect(cx).toBeCloseTo(0.5, 2);
      expect(result[i].guideFrom).toHaveLength(1);
      expect(result[i].predictedCenter).toBe(false);
    }
  });

  it('aplica regra de distância: não pareia vão estreito (~20px) entre duas pilhas vizinhas nem cruza filas', () => {
    const pitch = 75;
    const ys = [0.86, 0.72, 0.60, 0.50];
    const dets: Detection[] = [];

    // Pilha 1: x0..x1 com largura 0.14*s (centro 0.17)
    // Vão estreito entre Pilha 1 e Pilha 2: 0.035*s (< minPairWidthBase = 0.065, ~14px em 400px)
    // Pilha 2: x2..x3 com largura 0.14*s (centro 0.345)
    // Fila de objetos inteiros Black-Fold-Table em x = 0.75
    for (const y of ys) {
      const s = calcularEscalaProfundidade3D(y, pitch);
      const halfW = 0.07 * s;
      const gap = 0.035 * s;

      dets.push(makeDet(0.17 - halfW, y, 'table_joint', 0.9));
      dets.push(makeDet(0.17 + halfW, y, 'table_joint', 0.9));

      const p2Left = 0.17 + halfW + gap;
      dets.push(makeDet(p2Left, y, 'table_joint', 0.9));
      dets.push(makeDet(p2Left + 2 * halfW, y, 'table_joint', 0.9));

      dets.push(makeDet(0.75, y, 'Black-Fold-Table', 0.95, 0.05));
    }

    const frame = estimarOrientacaoDominante(
      dets.filter(d => d.label === 'table_joint').map(d => ({x: d.box.x + d.box.width / 2, y: d.box.y + d.box.height / 2})),
    );
    expect(Math.abs(frame.uL.y)).toBeGreaterThan(0.9);
    const rows = identificarFilasTableJoint(
      dets.filter(d => d.label === 'table_joint'),
      frame,
      pitch,
      DEFAULT_ROW_FILTER_CONFIG,
    );
    expect(rows).toHaveLength(4);

    const {pairs, unpaired} = parearFilasDeMesas(
      rows,
      dets.filter(d => d.label !== 'table_joint'),
      frame,
      pitch,
      DEFAULT_ROW_FILTER_CONFIG,
    );
    expect(pairs).toHaveLength(2);
    expect(unpaired).toHaveLength(0);
    // Verifica que pareou (0,1) e (2,3), nunca (1,2)
    expect(pairs[0][0].id).toBe(0);
    expect(pairs[0][1].id).toBe(1);
    expect(pairs[1][0].id).toBe(2);
    expect(pairs[1][1].id).toBe(3);

    const out = filtrarEParearDeteccoes(dets, {cameraPitch: pitch});
    const mesasJuntas = out.filter(d => d.label === 'table_joint');
    const mesasPretas = out.filter(d => d.label === 'Black-Fold-Table');
    expect(mesasJuntas).toHaveLength(8);
    expect(mesasPretas).toHaveLength(4);
  });

  it('detecta e pareia filas orientadas horizontalmente (ou inclinadas) reduzindo distância rumo ao topo', () => {
    const pitch = 75;
    const xs = [0.22, 0.30, 0.38, 0.46, 0.54];
    const dets: Detection[] = [];

    // Par horizontal centrado em y=0.60 com largura de mesa proporcional ao s(0.60)
    const s = calcularEscalaProfundidade3D(0.60, pitch);
    const halfH = 0.075 * s;
    for (const x of xs) {
      dets.push(makeDet(x, 0.60 - halfH, 'table_joint', 0.9));
      dets.push(makeDet(x, 0.60 + halfH, 'table_joint', 0.9));
    }

    const out = filtrarEParearDeteccoes(dets, {cameraPitch: pitch});
    expect(out).toHaveLength(5);
    for (const item of out) {
      const cy = item.box.y + item.box.height / 2;
      expect(cy).toBeCloseTo(0.60, 2);
      expect(item.guideFrom).toHaveLength(1);
    }
  });

  it('prediz objeto faltante em lacuna mantendo detecções reais com predictedCenter=false', () => {
    const pitch = 75;
    const ys = [0.85, 0.75, 0.65, 0.56, 0.48];
    const dets: Detection[] = [];

    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      const s = calcularEscalaProfundidade3D(y, pitch);
      const hw = 0.075 * s;
      // No índice 2, omite a junta em ambas as filas para criar uma lacuna real no meio da pilha
      if (i !== 2) {
        dets.push(makeDet(0.5 - hw, y, 'table_joint', 0.9));
        dets.push(makeDet(0.5 + hw, y, 'table_joint', 0.9));
      }
    }

    const out = filtrarEParearDeteccoes(dets, {cameraPitch: pitch});
    expect(out).toHaveLength(5);
    const preditas = out.filter(d => d.predictedCenter === true);
    const detectadas = out.filter(d => d.predictedCenter === false);
    expect(preditas).toHaveLength(1);
    expect(detectadas).toHaveLength(4);
    const predCx = preditas[0].box.x + preditas[0].box.width / 2;
    expect(predCx).toBeCloseTo(0.5, 2);
    expect(preditas[0].guideFrom).toHaveLength(1);
  });

  it('numera apenas 1 vez por mesa considerando estritamente a fila maior e descarta falsos positivos isolados', () => {
    const pitch = 75;
    const ysLeft = [0.88, 0.80, 0.72, 0.65, 0.59, 0.53]; // 6 juntas na fila maior
    const ysRight = [0.87, 0.78, 0.66, 0.54]; // 4 juntas na fila menor, com leve deslocamento
    const dets: Detection[] = [];

    for (const y of ysLeft) {
      const s = calcularEscalaProfundidade3D(y, pitch);
      dets.push(makeDet(0.45 - 0.08 * s, y, 'table_joint', 0.9));
    }
    for (const y of ysRight) {
      const s = calcularEscalaProfundidade3D(y, pitch);
      dets.push(makeDet(0.45 + 0.08 * s, y, 'table_joint', 0.88));
    }
    // Falsos positivos isolados longe das filas principais (como ruído em caixas vizinhas)
    dets.push(makeDet(0.82, 0.42, 'table_joint', 0.45));
    dets.push(makeDet(0.15, 0.35, 'table_joint', 0.40));

    const out = filtrarEParearDeteccoes(dets, {cameraPitch: pitch});
    expect(out).toHaveLength(6);
    for (const item of out) {
      expect(item.guideFrom).toHaveLength(1);
      // Como a fila esquerda tem mais detecções (6 vs 4), a linha-guia única parte sempre do lado esquerdo (< 0.45)
      expect(item.guideFrom![0].x).toBeLessThan(0.45);
    }
  });

  it('alinha do ponto mais baixo ao mais alto e prevê geometricamente objeto não detectado em lacuna', () => {
    const pitch = 75;
    // Grade física com 6 mesas em escala 3D; omitimos a 4ª mesa no lado esquerdo e/ou direito para testar a predição
    const ysAll = [0.88, 0.80, 0.725, 0.655, 0.59, 0.53];
    const dets: Detection[] = [];

    for (let i = 0; i < ysAll.length; i++) {
      const y = ysAll[i];
      const s = calcularEscalaProfundidade3D(y, pitch);
      // Omite a junta esquerda no índice 3 (lacuna no meio da fila maior) e a direita nos índices 1 e 3
      if (i !== 3) {
        dets.push(makeDet(0.5 - 0.08 * s, y, 'table_joint', 0.91));
      }
      if (i !== 1 && i !== 3) {
        dets.push(makeDet(0.5 + 0.08 * s, y, 'table_joint', 0.89));
      }
    }

    const out = filtrarEParearDeteccoes(dets, {cameraPitch: pitch});
    expect(out).toHaveLength(6);
    const previstas = out.filter(d => d.predictedCenter === true);
    const reais = out.filter(d => d.predictedCenter === false);
    expect(previstas).toHaveLength(1);
    expect(reais).toHaveLength(5);
    for (const item of out) {
      expect(item.guideFrom).toHaveLength(1);
      const cx = item.box.x + item.box.width / 2;
      expect(cx).toBeCloseTo(0.5, 1);
    }
  });

  it('retorna diagnóstico detalhado distinguindo ai_detected vs assumed_no_ai, pares, unpaired e micro-filas descartadas', () => {
    const pitch = 75;
    const ysAll = [0.88, 0.80, 0.725, 0.655, 0.59, 0.53];
    const dets: Detection[] = [];

    for (let i = 0; i < ysAll.length; i++) {
      const y = ysAll[i];
      const s = calcularEscalaProfundidade3D(y, pitch);
      if (i !== 3) {
        dets.push(makeDet(0.45 - 0.08 * s, y, 'table_joint', 0.91));
      }
      if (i !== 1 && i !== 3) {
        dets.push(makeDet(0.45 + 0.08 * s, y, 'table_joint', 0.89));
      }
    }
    // Duplicata na base esquerda (deve entrar em removedDuplicateJoints)
    dets.push(makeDet(0.45 - 0.08 * calcularEscalaProfundidade3D(0.88, pitch), 0.876, 'table_joint', 0.5));
    // Micro-fila isolada (deve entrar em discardedMicroRows)
    dets.push(makeDet(0.85, 0.40, 'table_joint', 0.42));

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(detections).toHaveLength(6);
    expect(diagnostics.counts.finalTotal).toBe(6);
    expect(diagnostics.counts.aiDetectedTables).toBe(5);
    expect(diagnostics.counts.assumedNoAiTables).toBe(1);
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(diagnostics.discardedMicroRows.length).toBeGreaterThanOrEqual(1);
    expect(diagnostics.discardedMicroRows[0].status).toBe('discarded_micro_row');

    const assumedSlots = diagnostics.pairs[0].slots.filter(s => s.source === 'assumed_no_ai');
    const aiSlots = diagnostics.pairs[0].slots.filter(s => s.source === 'ai_detected');
    expect(assumedSlots).toHaveLength(1);
    expect(assumedSlots[0].reason).toBe('internal_gap');
    expect(aiSlots).toHaveLength(5);

    const primaryRow = diagnostics.cleanRows.find(r => r.status === 'paired_primary');
    expect(primaryRow).toBeDefined();
    expect(primaryRow!.removedDuplicateJoints).toHaveLength(1);
  });
});
