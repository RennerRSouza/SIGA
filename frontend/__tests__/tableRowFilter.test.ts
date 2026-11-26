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

  it('não explode assumed_no_ai em pilhas próximas com caixas grandes e pareia lados largos (Caso 1)', () => {
    const pitch = 75;
    const ys = [0.88, 0.67, 0.46, 0.25, 0.06]; // dl ~ 0.21, 5 mesas empilhadas
    const dets: Detection[] = [];
    for (const y of ys) {
      // Boxes grandes (0.19 x 0.13) e lados em x=0.22 e x=0.78 (dt = 0.56)
      dets.push({box: {x: 0.22 - 0.095, y: y - 0.065, width: 0.19, height: 0.13}, score: 0.9, classId: 3, label: 'table_joint'});
      dets.push({box: {x: 0.78 - 0.095, y: y - 0.065, width: 0.19, height: 0.13}, score: 0.9, classId: 3, label: 'table_joint'});
    }

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(diagnostics.counts.assumedNoAiTables).toBe(0);
    expect(detections).toHaveLength(5);
    for (const d of detections) {
      expect(d.box.x + d.box.width / 2).toBeCloseTo(0.5, 1);
    }
  });

  it('funde filas paralelas coladas na mesma borda evitando dupla contagem (Caso 4)', () => {
    const pitch = 75;
    const ysMain = [0.88, 0.78, 0.68, 0.58, 0.48, 0.38];
    const dets: Detection[] = [];
    for (const y of ysMain) {
      // Lado direito da coluna em x=0.80
      dets.push(makeDet(0.80, y, 'table_joint', 0.9, 0.10));
      // Lado esquerdo da coluna dividido entre x=0.57 e x=0.53 (dt=0.04 < metade de 0.10)
      dets.push(makeDet(0.57, y, 'table_joint', 0.9, 0.10));
    }
    // 2 pontos ligeiramente deslocados na mesma borda esquerda (dt = 0.042)
    dets.push(makeDet(0.528, 0.78, 'table_joint', 0.7, 0.10));
    dets.push(makeDet(0.528, 0.28, 'table_joint', 0.72, 0.10));

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.cleanRowCount).toBe(2);
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(detections).toHaveLength(7);
  });

  it('não pareia fila principal com ponto isolado sem sobreposição longitudinal e reabsorve continuação colinear no topo', () => {
    const pitch = 75;
    const ys = [0.88, 0.78, 0.68, 0.58, 0.48, 0.38, 0.28];
    const dets: Detection[] = [];
    for (const y of ys) {
      dets.push(makeDet(0.30, y, 'table_joint', 0.9, 0.06));
      dets.push(makeDet(0.55, y, 'table_joint', 0.9, 0.06));
    }
    // Ponto colinear no topo de R1 (l ~ 0.19) que antes virava micro-fila descartada ou par espúrio
    dets.push(makeDet(0.565, 0.19, 'table_joint', 0.55, 0.06));

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.discardedMicroRows).toHaveLength(0);
    expect(detections).toHaveLength(8);
  });

  it('valida assumidos via scanner de parafuso cinza-brilhante: aceita/faz snap quando há parafuso e rejeita madeira vazia ou duplicata', () => {
    const pitch = 75;
    // Madeira escura 200x200 (R=70,G=45,B=30)
    const w = 200;
    const h = 200;
    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      data[i * 4] = 70;
      data[i * 4 + 1] = 45;
      data[i * 4 + 2] = 30;
      data[i * 4 + 3] = 255;
    }
    const paintScrew = (cxN: number, cyN: number) => {
      const cx = Math.round(cxN * w);
      const cy = Math.round(cyN * h);
      for (let py = cy - 3; py <= cy + 3; py++) {
        for (let px = cx - 3; px <= cx + 3; px++) {
          if ((px - cx) ** 2 + (py - cy) ** 2 <= 9 && px >= 0 && py >= 0 && px < w && py < h) {
            const idx = (py * w + px) * 4;
            data[idx] = 220;
            data[idx + 1] = 222;
            data[idx + 2] = 225;
          }
        }
      }
    };

    // 6 mesas em ys=[0.86, 0.77, 0.68, 0.59, 0.50, 0.41]; omitimos i=2 e i=4 da IA.
    // Só pintamos parafuso em i=2 (0.41, 0.68); i=4 (0.40, 0.50) fica madeira vazia!
    const ys = [0.86, 0.77, 0.68, 0.59, 0.50, 0.41];
    const dets: Detection[] = [];
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      if (i !== 2 && i !== 4) {
        paintScrew(0.40, y);
        paintScrew(0.60, y);
        dets.push(makeDet(0.40, y, 'table_joint', 0.92, 0.04));
        dets.push(makeDet(0.60, y, 'table_joint', 0.90, 0.04));
      }
    }
    paintScrew(0.41, 0.68); // parafuso real em i=2 (levemente deslocado para testar snap)

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {
      cameraPitch: pitch,
      imageRgba: {data, width: w, height: h},
      enableScrewVerification: true,
    });

    // 4 reais + 1 assumido com parafuso (i=2); i=4 rejeitado por no_screw_found
    expect(detections).toHaveLength(5);
    expect(diagnostics.counts.aiDetectedTables).toBe(4);
    expect(diagnostics.counts.assumedNoAiTables).toBe(1);
    expect(diagnostics.rejectedAssumedSlots).toHaveLength(1);
    expect(diagnostics.rejectedAssumedSlots[0].rejectReason).toBe('no_screw_found');

    const assumedSlot = diagnostics.pairs[0].slots.find(s => s.source === 'assumed_no_ai');
    expect(assumedSlot?.screwVerified).toBe(true);
    expect(assumedSlot?.cx).toBeCloseTo(0.41, 1);
  });

  it('absorve ponta superior com leve desvio lateral no Caso 1 evitando 6a contagem duplicada', () => {
    const pitch = 75;
    const ys = [0.88, 0.67, 0.46, 0.25, 0.06];
    const dets: Detection[] = [];
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      dets.push({box: {x: 0.22 - 0.095, y: y - 0.065, width: 0.19, height: 0.13}, score: 0.9, classId: 3, label: 'table_joint'});
      const rx = i === 4 ? 0.84 : 0.78; // 5a junta direita desviada ~0.06
      dets.push({box: {x: rx - 0.095, y: y - 0.065, width: 0.19, height: 0.13}, score: 0.6, classId: 3, label: 'table_joint'});
    }

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(detections).toHaveLength(5);
  });

  it('pareia R0+R1 em mesas horizontais em pé descartando fila de menor contagem (Caso 2)', () => {
    const pitch = 75;
    const dets: Detection[] = [];
    // R0: 13 juntas em y=0.11
    for (let i = 0; i < 13; i++) {
      const x = 0.06 + i * 0.072;
      dets.push({box: {x: x - 0.035, y: 0.11 - 0.0875, width: 0.07, height: 0.175}, score: 0.85, classId: 3, label: 'table_joint'});
    }
    // R1: 14 juntas em y=0.61 (par de R0)
    for (let i = 0; i < 14; i++) {
      const x = 0.045 + i * 0.072;
      dets.push({box: {x: x - 0.035, y: 0.61 - 0.0875, width: 0.07, height: 0.175}, score: 0.88, classId: 3, label: 'table_joint'});
    }
    // R2: 14 juntas em y=0.92 (fileira inferior sem par visível abaixo)
    for (let i = 0; i < 14; i++) {
      const x = 0.045 + i * 0.072;
      dets.push({box: {x: x - 0.035, y: 0.92 - 0.0875, width: 0.07, height: 0.175}, score: 0.90, classId: 3, label: 'table_joint'});
    }

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.cleanRowCount).toBe(3);
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.pairs[0].rowLId).toBe(0);
    expect(diagnostics.pairs[0].rowRId).toBe(1);
    expect(diagnostics.pairs[0].primaryRowId).toBe(1);
    expect(diagnostics.unpairedRows).toHaveLength(1);
    expect(diagnostics.unpairedRows[0].rowId).toBe(2);
    expect(detections).toHaveLength(28);
  });
});
