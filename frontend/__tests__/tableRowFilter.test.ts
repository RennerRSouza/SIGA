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
  it.each([
    ['compatível', 1, true],
    ['com espaçamento diferente', 2, false],
  ] as const)(
    'só aceita lacuna sem parafuso quando a pilha de referência é %s',
    (_reference, refStride, shouldInfer) => {
      const ys = Array.from({length: 13}, (_, index) => 0.22 + index * 0.05);
      const detections = ys.flatMap((y, index) => [
        ...(index !== 6 ? [makeDet(0.10, y), makeDet(0.30, y)] : []),
        ...(index % refStride === 0 ? [makeDet(0.37, y + 0.017), makeDet(0.57, y + 0.017)] : []),
      ]);
      const width = 192;
      const data = new Uint8Array(width * width * 4);
      for (const {box} of detections) {
        const cx = Math.round((box.x + box.width / 2) * width);
        const cy = Math.round((box.y + box.height / 2) * width);
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            data.set([220, 222, 225, 255], ((cy + dy) * width + cx + dx) * 4);
          }
        }
      }

      for (const imageRgba of [{data, width, height: width}, undefined]) {
        const {diagnostics} = filtrarEParearDeteccoesComDiagnostico(detections, {
          cameraPitch: 0,
          imageRgba,
          enableScrewVerification: true,
        });
        const target = diagnostics.pairs.find(pair => pair.slots.some(slot => slot.centerX < 0.3));
        expect(target?.slots.filter(slot => slot.source === 'ai_detected')).toHaveLength(12);
        const hidden = target?.slots.find(slot => Math.abs(slot.cy - ys[6]) < 0.01);
        if (shouldInfer) {
          expect(hidden).toMatchObject({source: 'assumed_no_ai', geometrySupported: true});
          expect(hidden?.screwVerified).toBeUndefined();
        } else {
          expect(hidden).toBeUndefined();
        }
      }
    },
  );

  it('centraliza o número entre as juntas locais quando as duas bordas desviam juntas', () => {
    const ys = [0.82, 0.76, 0.70, 0.64, 0.58, 0.52, 0.46, 0.40, 0.34];
    const dets = ys.flatMap(y => {
      const offset = y === 0.58 ? 0.012 : 0;
      return [makeDet(0.4 + offset, y), makeDet(0.6 + offset, y)];
    });
    const result = filtrarEParearDeteccoes(dets);
    const item = result.find(det => Math.abs((det.guideFrom?.[0]?.y ?? 0) - 0.58) < 0.001);
    expect(item).toBeDefined();
    expect(item!.box.x + item!.box.width / 2).toBeCloseTo(0.512, 4);
  });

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

  it.each([false, true])(
    'preserva a borda independente quando quatro trilhos concorrem pelo mesmo trecho (com extensão: %s)',
    hasUncoveredTip => {
      const frame = {uL: {x: 0, y: -1}, uT: {x: 1, y: 0}};
      const ys = Array.from({length: 12}, (_, index) => 0.22 + index * 0.04);
      const dets = ys.flatMap(y => [
        makeDet(0.10, y + 0.012),
        makeDet(0.28, y),
        makeDet(0.36, y),
        makeDet(0.45, y + 0.016),
      ]);
      if (hasUncoveredTip) {
        dets.push(makeDet(0.45, 0.73));
      }
      const rows = identificarFilasTableJoint(dets, frame, 0, DEFAULT_ROW_FILTER_CONFIG);
      const {pairs, unpaired, covered} = parearFilasDeMesas(
        rows, [], frame, 0, DEFAULT_ROW_FILTER_CONFIG,
      );
      const rowIds = pairs.map(pair => pair.map(row => row.id));
      if (hasUncoveredTip) {
        expect(covered).toHaveLength(0);
        expect(rowIds).toEqual([[0, 1], [2, 3]]);
      } else {
        expect(rowIds).toEqual([[1, 2]]);
        expect(covered.map(({row}) => row.id)).toEqual([3]);
        expect(unpaired.map(row => row.id)).toEqual([0]);
      }
    },
  );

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
    expect(previstas[0].maskBox).toBeNull();
    for (const item of reais) {
      expect(dets.some(original => original.box === item.maskBox)).toBe(true);
      expect(item.maskBox).not.toEqual(item.box);
    }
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

  it('preserva mesas reais comprimidas no fundo (y < 0.4) e remove apenas duplicatas reais', () => {
    const pitch = 75;
    const ys = [
      0.48, 0.46, 0.44, 0.42, 0.40, 0.38, 0.36, 0.342, 0.325, 0.31, 0.296, 0.283, 0.271, 0.26, 0.25,
      0.24, 0.231, 0.222, 0.213, 0.205, 0.197, 0.189,
    ];
    const dets: Detection[] = [];
    for (const y of ys) {
      const s = calcularEscalaProfundidade3D(y, pitch);
      const hw = 0.095 * s;
      const boxH = 0.012 + 0.012 * ((y - 0.18) / 0.30);
      dets.push({
        box: {x: 0.5 - hw - 0.02, y: y - boxH / 2, width: 0.04, height: boxH},
        score: 0.85,
        classId: 3,
        label: 'table_joint',
      });
      dets.push({
        box: {x: 0.5 + hw - 0.02, y: y - boxH / 2, width: 0.04, height: boxH},
        score: 0.82,
        classId: 3,
        label: 'table_joint',
      });
    }
    // Duas duplicatas reais (dl = 0.003) na fila esquerda
    const dupYs = [0.253, 0.397];
    for (const dy of dupYs) {
      const s = calcularEscalaProfundidade3D(dy, pitch);
      const hw = 0.095 * s;
      dets.push({
        box: {x: 0.5 - hw - 0.02, y: dy - 0.007, width: 0.04, height: 0.014},
        score: 0.4,
        classId: 3,
        label: 'table_joint',
      });
    }

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(detections).toHaveLength(ys.length);
    const primary = diagnostics.cleanRows.find(r => r.status === 'paired_primary');
    expect(primary?.removedDuplicateJoints).toHaveLength(2);
  });

  it('preserva juntas em perspectiva oblíqua (~225°) com caixas largas e funde fragmentos ponta-a-ponta', () => {
    const pitch = 75;
    const dets: Detection[] = [];
    // Três colunas ou par oblíquo a 45°: uL ~ (-0.707, -0.707), caixas achatadas (w=0.046, h=0.016)
    const steps = 12;
    for (let i = 0; i < steps; i++) {
      // Pula gap pequeno no meio do trilho esquerdo para testar fusão ponta-a-ponta com leve curvatura
      const tCurv = i >= 6 ? 0.014 : 0;
      const baseCx = 0.72 - i * 0.026;
      const baseCy = 0.72 - i * 0.026;
      // Trilho esquerdo
      dets.push({
        box: {x: baseCx - 0.07 + tCurv - 0.023, y: baseCy + 0.07 - tCurv - 0.008, width: 0.046, height: 0.016},
        score: 0.85,
        classId: 3,
        label: 'table_joint',
      });
      // Trilho direito
      dets.push({
        box: {x: baseCx + 0.07 - 0.023, y: baseCy - 0.07 - 0.008, width: 0.046, height: 0.016},
        score: 0.84,
        classId: 3,
        label: 'table_joint',
      });
    }

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(detections).toHaveLength(steps);
  });

  it('desduplica Black-Fold-Table deslocada por SAHI preservando mesas pretas consecutivas empilhadas', () => {
    const pitch = 75;
    const dets: Detection[] = [];
    const ys = [0.20, 0.214, 0.228, 0.242, 0.256];
    for (const y of ys) {
      dets.push({
        box: {x: 0.75 - 0.06, y: y - 0.0055, width: 0.12, height: 0.011},
        score: 0.9,
        classId: 0,
        label: 'Black-Fold-Table',
      });
    }
    // Duplicata SAHI da mesa y=0.228 deslocada em X (dx=0.020) e pequeno dy (0.0036)
    dets.push({
      box: {x: 0.77 - 0.06, y: 0.2316 - 0.0055, width: 0.12, height: 0.011},
      score: 0.65,
      classId: 0,
      label: 'Black-Fold-Table',
    });

    const out = filtrarEParearDeteccoes(dets, {cameraPitch: pitch});
    expect(out.filter(d => d.label === 'Black-Fold-Table')).toHaveLength(ys.length);
  });

  it('descarta ruído intersticial entre filas longas sem quebrar pareamento e funde sub-filas cruzadas na mesma borda', () => {
    const pitch = 75;
    const dets: Detection[] = [];
    for (let i = 0; i < 22; i++) {
      const y = 0.90 - i * 0.032;
      dets.push(makeDet(0.25, y, 'table_joint', 0.9, 0.03));
      dets.push(makeDet(0.42, y, 'table_joint', 0.88, 0.03));
      // Adiciona alguns pontos de sub-fila cruzada colada na borda direita (x=0.435->0.405)
      if (i % 3 === 0) {
        const crossX = 0.435 - (i / 21) * 0.03;
        dets.push(makeDet(crossX, y + 0.002, 'table_joint', 0.65, 0.03));
      }
    }
    // Ruído intersticial de 4 juntas no meio das duas filas (x=0.335) — não deve quebrar DP
    for (let i = 0; i < 4; i++) {
      const y = 0.72 - i * 0.055;
      dets.push(makeDet(0.335, y, 'table_joint', 0.55, 0.03));
    }

    const {diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.cleanRowCount).toBe(2);
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(diagnostics.discardedMicroRows.length).toBeGreaterThanOrEqual(1);
  });

  it('aceita e faz snap em lacuna de pilha apertada (passo < 0.02) sem rejeição falsa por cross_row_overlap ou duplicate_screw', () => {
    const pitch = 75;
    const w = 240;
    const h = 240;
    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      data[i * 4] = 65;
      data[i * 4 + 1] = 42;
      data[i * 4 + 2] = 28;
      data[i * 4 + 3] = 255;
    }
    const paintScrew = (cxN: number, cyN: number) => {
      const cx = Math.round(cxN * w);
      const cy = Math.round(cyN * h);
      for (let py = cy - 2; py <= cy + 2; py++) {
        for (let px = cx - 2; px <= cx + 2; px++) {
          if (px >= 0 && py >= 0 && px < w && py < h) {
            const idx = (py * w + px) * 4;
            data[idx] = 220;
            data[idx + 1] = 222;
            data[idx + 2] = 225;
          }
        }
      }
    };

    const ys = [0.60, 0.586, 0.572, 0.558, 0.544, 0.530, 0.516];
    const dets: Detection[] = [];
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      if (i !== 3) {
        paintScrew(0.42, y);
        paintScrew(0.58, y);
        dets.push({box: {x: 0.42 - 0.02, y: y - 0.007, width: 0.04, height: 0.014}, score: 0.9, classId: 3, label: 'table_joint'});
        dets.push({box: {x: 0.58 - 0.02, y: y - 0.007, width: 0.04, height: 0.014}, score: 0.88, classId: 3, label: 'table_joint'});
      }
    }
    // Parafuso real na lacuna i=3 (0.422, 0.558)
    paintScrew(0.422, 0.558);

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {
      cameraPitch: pitch,
      imageRgba: {data, width: w, height: h},
      enableScrewVerification: true,
    });

    expect(detections).toHaveLength(ys.length);
    expect(diagnostics.counts.assumedNoAiTables).toBe(1);
    expect(diagnostics.rejectedAssumedSlots).toHaveLength(0);
  });

  it('projeta fila unpaired perto da borda consistentemente para o lado oposto da fila pareada sem inverter no meio da coluna', () => {
    const pitch = 75;
    const ys = [0.90, 0.80, 0.70, 0.60, 0.50, 0.40, 0.30, 0.20];
    const dets: Detection[] = [];
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      const s = calcularEscalaProfundidade3D(y, pitch);
      // Coluna pareada à direita (x = 0.46 e x = 0.78, largura 0.32*s, 8 juntas cada)
      dets.push(makeDet(0.62 - 0.16 * s, y, 'table_joint', 0.9));
      dets.push(makeDet(0.62 + 0.16 * s, y, 'table_joint', 0.9));
      // Fila unpaired à esquerda perto da borda (6 juntas, x = 0.18..0.24): centro deve ir SEMPRE para a esquerda (< cx)
      if (i < 6) {
        dets.push(makeDet(0.16 + 0.08 * (1 - s), y, 'table_joint', 0.88));
      }
    }

    const {diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(1);
    expect(diagnostics.unpairedRows[0].slots).toHaveLength(6);
    for (const slot of diagnostics.unpairedRows[0].slots) {
      expect(slot.centerX).toBeLessThan(slot.cx);
    }
  });

  it('desduplica fatias finas contidas e sobreposições SAHI finas em Black-Fold-Table preservando empilhamento alto real', () => {
    const pitch = 75;
    const dets: Detection[] = [
      // Pilha rasa (h <= 0.022) com duplicata SAHI fina (ovY >= 0.44, ovX >= 0.80)
      {box: {x: 0.70, y: 0.30, width: 0.16, height: 0.016}, score: 0.85, classId: 0, label: 'Black-Fold-Table'},
      {box: {x: 0.702, y: 0.308, width: 0.16, height: 0.016}, score: 0.45, classId: 0, label: 'Black-Fold-Table'},
      {box: {x: 0.70, y: 0.33, width: 0.16, height: 0.016}, score: 0.88, classId: 0, label: 'Black-Fold-Table'},
      // Pilha alta real (h = 0.034, dy = 0.018 > minDistL, ovY = 0.47) + 1 fatia fina contida (h = 0.010, ovY = 1.0)
      {box: {x: 0.20, y: 0.50, width: 0.24, height: 0.034}, score: 0.9, classId: 0, label: 'Black-Fold-Table'},
      {box: {x: 0.20, y: 0.518, width: 0.24, height: 0.034}, score: 0.87, classId: 0, label: 'Black-Fold-Table'},
      {box: {x: 0.201, y: 0.510, width: 0.24, height: 0.010}, score: 0.42, classId: 0, label: 'Black-Fold-Table'},
    ];

    const out = filtrarEParearDeteccoes(dets, {cameraPitch: pitch});
    expect(out.filter(d => d.label === 'Black-Fold-Table')).toHaveLength(4);
  });

  it('rejeita par estreito espúrio quando a cena tem pilhas largas consistentes (v5)', () => {
    const pitch = 75;
    const ys = [0.85, 0.75, 0.65, 0.56, 0.48, 0.41];
    // 3 pilhas reais largas (~0.16*s) intercaladas por fendas (<0.065*s) com 1 falso par estreito (~0.070*s) no meio
    const rowCenters = [0.14, 0.30, 0.35, 0.42, 0.47, 0.63, 0.68, 0.84];
    const dets: Detection[] = [];
    for (const y of ys) {
      const s = calcularEscalaProfundidade3D(y, pitch);
      for (const rc of rowCenters) {
        dets.push(makeDet(0.5 + (rc - 0.5) * s, y, 'table_joint', 0.9));
      }
    }

    const {diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(3);
  });

  it('absorve continuação longitudinal de trilho pareado em vez de duplicar como unpaired (v5)', () => {
    const pitch = 75;
    const dets: Detection[] = [];
    // Pilha única vertical longa com leve curvatura/desvio no topo que antes gerava unpaired no trilho esquerdo
    const ys = [0.88, 0.80, 0.72, 0.64, 0.56, 0.48, 0.41, 0.35, 0.30, 0.25];
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      const s = calcularEscalaProfundidade3D(y, pitch);
      const drift = i >= 6 ? -0.024 : 0;
      dets.push(makeDet(0.50 - 0.08 * s + drift, y, 'table_joint', 0.9));
      dets.push(makeDet(0.50 + 0.08 * s, y, 'table_joint', 0.9));
    }

    const {diagnostics, detections} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(detections.length).toBeGreaterThanOrEqual(9);
    expect(detections.length).toBeLessThanOrEqual(11);
  });

  it('poda ponta outlier distante sem parceiro (parede de concreto) e limita vãos grandes de internal_gap (v5)', () => {
    const pitch = 75;
    const ys = [0.85, 0.77, 0.69, 0.61, 0.54]; // 5 mesas, step ~ 0.075
    const dets: Detection[] = [];
    for (const y of ys) {
      const s = calcularEscalaProfundidade3D(y, pitch);
      dets.push(makeDet(0.50 - 0.08 * s, y, 'table_joint', 0.92));
      dets.push(makeDet(0.50 + 0.08 * s, y, 'table_joint', 0.90));
    }
    // Falso positivo distante na parede de concreto (y=0.18 -> gap > 4.5 * step, score=0.38 < 0.65, sem parceiro)
    dets.push(makeDet(0.50 - 0.04, 0.18, 'table_joint', 0.38));

    const {diagnostics, detections} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.counts.assumedNoAiTables).toBe(0);
    expect(detections).toHaveLength(5);
  });

  it('mantém pilha horizontal com escala 3D de primeiro plano agrupada sem estilhaçar em micro-filas (v5)', () => {
    const pitch = 75;
    const frameBase = [
      // Fundo denso (y=0.22..0.28)
      {x: 0.30, y: 0.22}, {x: 0.38, y: 0.22}, {x: 0.46, y: 0.22}, {x: 0.54, y: 0.22}, {x: 0.62, y: 0.22}, {x: 0.70, y: 0.22},
      {x: 0.30, y: 0.28}, {x: 0.38, y: 0.28}, {x: 0.46, y: 0.28}, {x: 0.54, y: 0.28}, {x: 0.62, y: 0.28}, {x: 0.70, y: 0.28},
      // Frente próxima à câmera (escala maior -> leve jitter vertical de +-0.018 não pode estilhaçar)
      {x: 0.20, y: 0.52}, {x: 0.34, y: 0.535}, {x: 0.48, y: 0.515}, {x: 0.62, y: 0.53},
      {x: 0.20, y: 0.62}, {x: 0.34, y: 0.635}, {x: 0.48, y: 0.615}, {x: 0.62, y: 0.63},
    ];
    const dets = frameBase.map(p => makeDet(p.x, p.y, 'table_joint', 0.9, p.y > 0.4 ? 0.035 : 0.02));

    const {diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(2);
    expect(diagnostics.discardedMicroRows).toHaveLength(0);
  });

  it('ignora outlier isolado na extremidade ao calcular o centro robusto das mesas pareadas', () => {
    const pitch = 75;
    const ys = [0.80, 0.76, 0.72, 0.68, 0.64, 0.60, 0.56, 0.52, 0.48, 0.44, 0.40, 0.36, 0.33];
    const dets: Detection[] = [];
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      // Trilho esquerdo estável em x=0.50; trilho direito em x=0.59, exceto um único outlier extremo no topo em x=0.64
      dets.push(makeDet(0.50, y, 'table_joint', 0.92));
      const rightX = i === ys.length - 1 ? 0.64 : 0.59;
      dets.push(makeDet(rightX, y, 'table_joint', 0.90));
    }

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: pitch});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(detections).toHaveLength(ys.length);

    // Topo da pilha (última detecção): centro robusto deve ficar próximo de (0.50 + 0.59)/2 = 0.545, não em 0.570
    const topDet = detections[detections.length - 1];
    const topCenterX = topDet.box.x + topDet.box.width / 2;
    expect(Math.abs(topCenterX - 0.545)).toBeLessThan(0.012);
  });

  it('estima orientação dominante diagonal sem colapsar para 0 grau quando t é negativo (~170 deg)', () => {
    const dets: Detection[] = [];
    // Inclinação de 171 deg (uL ≈ (-0.9877, 0.1564), uT ≈ (-0.1564, -0.9877)), gerando projeções t negativas
    const rad = (171 * Math.PI) / 180;
    const uLx = Math.cos(rad);
    const uLy = Math.sin(rad);
    const uTx = -uLy;
    const uTy = uLx;

    const pairOffsets = [-0.46, -0.41, -0.37, -0.32, -0.28, -0.23];
    for (let s = 0; s < 16; s++) {
      const l = -0.20 - s * 0.025;
      for (const t of pairOffsets) {
        dets.push(makeDet(l * uLx + t * uTx, l * uLy + t * uTy, 'table_joint', 0.90));
      }
    }

    const frame = estimarOrientacaoDominante(dets.map(d => ({
      x: d.box.x + d.box.width / 2,
      y: d.box.y + d.box.height / 2,
    })));
    // Não pode colapsar para horizontal estrito (0 deg); componente sin precisa seguir inclinação diagonal (~0.156)
    expect(Math.abs(frame.uL.y)).toBeGreaterThan(0.08);

    const {diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets);
    expect(diagnostics.pairs).toHaveLength(3);
    expect(diagnostics.unpairedRows).toHaveLength(0);
  });

  it('mantém trilhos diagonais em ~225 deg no modo 3D em perspectiva sem formar pares estreitos entre pilhas', () => {
    const dets: Detection[] = [];
    // Eixo diagonal ~225 deg (|uL.y| ≈ 0.707 >= 0.45): duas pilhas com vão interno largo e vão entre-pilhas estreito (0.036)
    const rad = (225 * Math.PI) / 180;
    const uLx = Math.cos(rad);
    const uLy = Math.sin(rad);
    const uTx = -uLy;
    const uTy = uLx;
    const railTs = [-0.04, 0.08, 0.116, 0.236];

    for (let s = 0; s < 14; s++) {
      const l = -0.50 - s * 0.028;
      for (const t of railTs) {
        const x = 0.20 + l * uLx + t * uTx;
        const y = 0.18 + l * uLy + t * uTy;
        if (x > 0.03 && x < 0.97 && y > 0.03 && y < 0.97) {
          dets.push(makeDet(x, y, 'table_joint', 0.90));
        }
      }
    }

    const {diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets);
    expect(Math.abs(diagnostics.frame.uL.y)).toBeGreaterThanOrEqual(0.45);
    expect(diagnostics.pairs).toHaveLength(2);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    for (const pair of diagnostics.pairs) {
      expect(pair.normWidth).toBeGreaterThanOrEqual(DEFAULT_ROW_FILTER_CONFIG.minPairWidthBase);
    }
  });

  it('reatribui detecção deslocada para o trilho mais próximo no refinamento EM em vez de roubar do vizinho', () => {
    const dets: Detection[] = [];
    // Par esquerdo (x=0.22 e x=0.33→0.37) e par direito (x=0.415 e x=0.55)
    // No topo (y=0.38), o trilho R1 (x=0.33→0.37) termina em 0.37 enquanto R2 segue reto em x=0.415.
    const ys = [0.76, 0.73, 0.70, 0.67, 0.64, 0.61, 0.58, 0.55, 0.52, 0.49, 0.46, 0.43, 0.40];
    for (let i = 0; i < ys.length; i++) {
      const y = ys[i];
      const r1x = 0.33 + i * 0.003; // vai até ~0.366
      dets.push(makeDet(0.22, y, 'table_joint', 0.92));
      dets.push(makeDet(r1x, y, 'table_joint', 0.92));
      dets.push(makeDet(0.415, y, 'table_joint', 0.92));
      dets.push(makeDet(0.55, y, 'table_joint', 0.92));
    }
    // Junta adicional no topo pertencente ao trilho x=0.415 (ligeiramente deslocada para 0.404):
    // está muito mais perto da reta de x=0.415 (0.011) do que da reta de R1 (~0.038).
    dets.push(makeDet(0.404, 0.37, 'table_joint', 0.90));
    dets.push(makeDet(0.55, 0.37, 'table_joint', 0.90));

    const frame = {uL: {x: 0, y: -1}, uT: {x: 1, y: 0}};
    const rows = identificarFilasTableJoint(dets, frame, 75, DEFAULT_ROW_FILTER_CONFIG);
    expect(rows).toHaveLength(4);
    const rightInnerRow = rows[2];
    const stolenIntoR1 = rows[1].joints.some(j => Math.abs(j.cx - 0.404) < 0.004 && Math.abs(j.cy - 0.37) < 0.004);
    const keptInR2 = rightInnerRow.joints.some(j => Math.abs(j.cx - 0.404) < 0.004 && Math.abs(j.cy - 0.37) < 0.004);
    expect(stolenIntoR1).toBe(false);
    expect(keptInR2).toBe(true);
  });

  it('poda ponta outlier distante em uma extremidade antes do pareamento sem quebrar lacunas internas reais', () => {
    const dets: Detection[] = [];
    // 10 mesas reais em y=[0.80..0.53] (passo 0.03), com lacuna interna em y=0.68 no trilho direito
    const ys = [0.80, 0.77, 0.74, 0.71, 0.68, 0.65, 0.62, 0.59, 0.56, 0.53];
    for (const y of ys) {
      dets.push(makeDet(0.40, y, 'table_joint', 0.92));
      if (Math.abs(y - 0.68) > 0.005) {
        dets.push(makeDet(0.49, y, 'table_joint', 0.92));
      }
    }
    // Ponta falsa distante no chão/banco na extremidade superior direita (y=0.33, gap = 0.20 >> 4.2 * step)
    dets.push(makeDet(0.49, 0.33, 'table_joint', 0.50));

    const {detections, diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets, {cameraPitch: 75});
    expect(diagnostics.pairs).toHaveLength(1);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    // A ponta distante em y=0.33 deve ser podada sem impedir o pareamento das 10 mesas (incluindo lacuna interna em 0.68)
    expect(detections.some(d => d.box.y < 0.38)).toBe(false);
    expect(detections).toHaveLength(10);
  });

  it('suprime objetos diretos isolados de baixa confiança (<0.40) em cena dominante de juntas, mas preserva pilhas reais >=3', () => {
    const baseJoints: Detection[] = [];
    for (let i = 0; i < 12; i++) {
      const y = 0.82 - i * 0.032;
      baseJoints.push(makeDet(0.35, y, 'table_joint', 0.92));
      baseJoints.push(makeDet(0.44, y, 'table_joint', 0.92));
    }

    // Caso A: 2 FPs isolados de gradil marcados como Black-Fold-Table com score < 0.40 -> suprimidos
    const withIsolatedFps: Detection[] = [
      ...baseJoints,
      makeDet(0.76, 0.10, 'Black-Fold-Table', 0.35, 0.06),
      makeDet(0.84, 0.14, 'Black-Fold-Table', 0.28, 0.06),
    ];
    const resSuppressed = filtrarEParearDeteccoesComDiagnostico(withIsolatedFps, {cameraPitch: 75});
    expect(resSuppressed.diagnostics.counts.directObjects).toBe(0);

    // Caso B: pilha real de 3 Black-Fold-Table -> preservada mesmo com confiança moderada
    const withRealStack: Detection[] = [
      ...baseJoints,
      makeDet(0.76, 0.30, 'Black-Fold-Table', 0.36, 0.06),
      makeDet(0.80, 0.38, 'Black-Fold-Table', 0.36, 0.06),
      makeDet(0.84, 0.46, 'Black-Fold-Table', 0.36, 0.06),
    ];
    const resPreserved = filtrarEParearDeteccoesComDiagnostico(withRealStack, {cameraPitch: 75});
    expect(resPreserved.diagnostics.counts.directObjects).toBe(3);
  });

  it('poda falso positivo isolado na ponta em vão vazio (ex: banco lateral), mas preserva ponta real com parafuso ponte', () => {
    const w = 240;
    const h = 240;
    const paintScrew = (buf: Uint8Array, cxN: number, cyN: number) => {
      const cx = Math.round(cxN * w);
      const cy = Math.round(cyN * h);
      for (let py = cy - 2; py <= cy + 2; py++) {
        for (let px = cx - 2; px <= cx + 2; px++) {
          if (px >= 0 && py >= 0 && px < w && py < h) {
            const idx = (py * w + px) * 4;
            buf[idx] = 225;
            buf[idx + 1] = 228;
            buf[idx + 2] = 232;
          }
        }
      }
    };
    const makeCanvas = () => {
      const buf = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        buf[i * 4] = 75;
        buf[i * 4 + 1] = 50;
        buf[i * 4 + 2] = 35;
        buf[i * 4 + 3] = 255;
      }
      return buf;
    };

    // Pilha horizontal de 12 mesas em x=[0.20..0.53] (passo 0.03), y_R0=0.40, y_R1=0.48
    const xs = [0.20, 0.23, 0.26, 0.29, 0.32, 0.35, 0.38, 0.41, 0.44, 0.47, 0.50, 0.53];
    const baseDets: Detection[] = [];
    const dataEmpty = makeCanvas();
    const dataBridge = makeCanvas();
    for (const x of xs) {
      baseDets.push(makeDet(x, 0.40, 'table_joint', 0.90));
      baseDets.push(makeDet(x, 0.48, 'table_joint', 0.90));
      paintScrew(dataEmpty, x, 0.40);
      paintScrew(dataBridge, x, 0.40);
    }
    // Ponta distante à direita (x=0.61, gap = 0.08 ≈ 2.67x passo) com baixa confiança (0.45) e sem parceiro em R1
    const detsWithTip = [...baseDets, makeDet(0.61, 0.40, 'table_joint', 0.45)];
    paintScrew(dataEmpty, 0.61, 0.40);
    paintScrew(dataBridge, 0.61, 0.40);
    // No canvas com parafuso ponte, há parafuso cinza-brilhante no meio da ponte (0.57, 0.40)
    paintScrew(dataBridge, 0.57, 0.40);

    const emptyRes = filtrarEParearDeteccoesComDiagnostico(detsWithTip, {
      imageRgba: {data: dataEmpty, width: w, height: h},
      enableScrewVerification: true,
    });
    expect(emptyRes.detections).toHaveLength(xs.length);

    const bridgedRes = filtrarEParearDeteccoesComDiagnostico(detsWithTip, {
      imageRgba: {data: dataBridge, width: w, height: h},
      enableScrewVerification: true,
    });
    expect(bridgedRes.detections.length).toBeGreaterThanOrEqual(xs.length + 1);
  });

  it('agrupa pilhas horizontais densas por melhor par aglomerativo sem roubar fragmento da pilha vizinha', () => {
    const dets: Detection[] = [];
    // Três pilhas horizontais paralelas (6 trilhos próximos entre si, >20 juntas)
    // A segunda fila (y ≈ 0.34) sofre um desvio/gap central que cria um fragmento curto na metade direita;
    // a fusão aglomerativa deve reuni-lo ao próprio trilho (0.340), nunca ao trilho vizinho (0.312).
    const railsY = [0.312, 0.340, 0.372, 0.402, 0.435, 0.470];
    const xs = Array.from({length: 16}, (_, i) => 0.14 + i * 0.036);
    for (let rIdx = 0; rIdx < railsY.length; rIdx++) {
      const yBase = railsY[rIdx];
      for (let i = 0; i < xs.length; i++) {
        // Deixa um vão no meio de y=0.340 para simular fragmento colinear na direita
        if (rIdx === 1 && (i === 7 || i === 8)) {
          continue;
        }
        const yJit = rIdx === 1 && i > 8 ? yBase + 0.002 : yBase;
        dets.push(makeDet(xs[i], yJit, 'table_joint', 0.90, 0.022));
      }
    }

    const {diagnostics} = filtrarEParearDeteccoesComDiagnostico(dets);
    expect(diagnostics.pairs).toHaveLength(3);
    expect(diagnostics.unpairedRows).toHaveLength(0);
    expect(diagnostics.cleanRows).toHaveLength(6);
  });
});
