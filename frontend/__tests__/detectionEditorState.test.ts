import {boxOnImage, containImage, clampTransform, detectionMaskOnImage, focalZoom, imageToViewport, viewportToImage, INITIAL_TRANSFORM} from '../src/core/utils/imageCoordinates';
import {countByClass, createEditorHistory, divergenceByClass, editAtPoint, editorReducer, markerBadge, maxDivergence, totalOf} from '../src/core/utils/detectionEditorState';
import {computeMarkerLayout} from '../src/core/ai/markerLayout';
import type {Detection} from '../src/domain/entities/Detection';

const viewport = {width: 400, height: 600};
const rect = containImage(viewport, {width: 800, height: 400})!;
const cls = {classId: 2, label: 'Gradil'};
const table: Detection = {box: {x: 0.39, y: 0.49, width: 0.02, height: 0.02}, score: 0.9, classId: 0, label: 'Black-Fold-Table'};

describe('editor de deteccoes', () => {
  it('projeta a caixa observada, sem cobrir o número recentralizado nem lacunas inferidas', () => {
    const observed = {x: 0.125, y: 0.25, width: 0.125, height: 0.25};
    expect(detectionMaskOnImage({...table, maskBox: observed}, rect))
      .toEqual({x: 50, y: 50, width: 50, height: 50});
    expect(detectionMaskOnImage({...table, maskBox: null}, rect)).toBeNull();
    expect(detectionMaskOnImage(table, rect)).toEqual(boxOnImage(table.box, rect));
  });
  it('projeta e recorta a caixa da IA dentro da foto, sem cobrir a letterbox', () => {
    expect(boxOnImage({x: -0.125, y: 0.75, width: 0.375, height: 0.5}, rect))
      .toEqual({x: 0, y: 150, width: 100, height: 50});
    expect(boxOnImage({x: 1, y: 0, width: 0.5, height: 0.5}, rect)).toBeNull();
    expect(boxOnImage({x: 0, y: 0, width: Infinity, height: 0.5}, rect)).toBeNull();
    expect(boxOnImage({x: 0.5, y: 0.5, width: 0, height: 0}, rect)).toBeNull();
  });
  it('respeita letterbox e coordenadas de foto retangular', () => {
    expect(rect).toEqual({x: 0, y: 200, width: 400, height: 200});
    expect(viewportToImage({x: 200, y: 100}, rect, INITIAL_TRANSFORM)).toBeNull();
    expect(viewportToImage({x: 200, y: 300}, rect, INITIAL_TRANSFORM)).toEqual({x: 0.5, y: 0.5});
  });
  it.each([
    [{width: 400, height: 800}, {x: 50, y: 0, width: 300, height: 600}],
    [{width: 400, height: 400}, {x: 0, y: 100, width: 400, height: 400}],
  ])('preserva proporção e alinhamento para a imagem %o', (size, expected) => {
    const fitted = containImage(viewport, size)!;
    expect(fitted).toEqual(expected);
    const marker = {x: 0.25, y: 0.75};
    const transform = {scale: 2, x: -20, y: 40};
    const point = imageToViewport(marker, fitted, transform);
    expect(viewportToImage(point, fitted, transform)).toEqual(marker);
  });
  it('mantem foco da pinca e permite deslocamento', () => {
    const focus = {x: 280, y: 300};
    const t = focalZoom(INITIAL_TRANSFORM, focus, focus, 3, viewport, rect);
    const p = imageToViewport({x: 0.7, y: 0.5}, rect, t);
    expect(p.x).toBeCloseTo(focus.x);
    expect(p.y).toBeCloseTo(focus.y);
    expect(clampTransform({...t, x: 9999}, viewport, rect).x).toBe(400);
  });
  it('preserva coordenadas apos zoom e pan', () => {
    const t = {scale: 4, x: -130, y: 70};
    const original = {x: 0.6, y: 0.4};
    const p = viewportToImage(imageToViewport(original, rect, t), rect, t)!;
    expect(p.x).toBeCloseTo(original.x);
    expect(p.y).toBeCloseTo(original.y);
  });
  it('permite arrastar a borda inferior da foto acima dos controles', () => {
    const t = clampTransform({scale: 4, x: 0, y: -1000}, viewport, rect, 150);
    expect(imageToViewport({x: 0.5, y: 1}, rect, t).y).toBe(450);
  });
  it('modo mao, letterbox e falta de classe nao alteram deteccoes', () => {
    const items = [table];
    const p = {x: 160, y: 300};
    expect(editAtPoint(items, 'navigate', p, rect, INITIAL_TRANSFORM, cls)).toBe(items);
    expect(editAtPoint(items, 'add', {x: 150, y: 90}, rect, INITIAL_TRANSFORM, cls)).toBe(items);
    expect(editAtPoint(items, 'add', p, rect, INITIAL_TRANSFORM, null)).toBe(items);
  });
  it('adiciona classe correta e remove somente o ponto tocado', () => {
    const t = {scale: 4, x: -130, y: 70};
    const p = imageToViewport({x: 0.7, y: 0.4}, rect, t);
    const items = editAtPoint([table], 'add', p, rect, t, cls);
    expect(countByClass(items)).toEqual({'Black-Fold-Table': 1, Gradil: 1});
    expect(editAtPoint(items, 'remove', p, rect, t, null)).toEqual([table]);
  });
  it('permite corrigir classes de modelos diferentes sem misturar os totais', () => {
    const transform = {scale: 2, x: -35, y: 12};
    const ponto = (x: number) => imageToViewport({x, y: 0.5}, rect, transform);
    const cadeira = {classId: 61, label: 'efficientdet_lite2_61'};
    const comGradil = editAtPoint([table], 'add', ponto(0.6), rect, transform, cls);
    const comCadeira = editAtPoint(comGradil, 'add', ponto(0.8), rect, transform, cadeira);
    expect(countByClass(comCadeira)).toEqual({'Black-Fold-Table': 1, Gradil: 1, efficientdet_lite2_61: 1});
    expect(editAtPoint(comCadeira, 'navigate', ponto(0.6), rect, transform, null)).toBe(comCadeira);
    const restante = editAtPoint(comCadeira, 'remove', ponto(0.6), rect, transform, null);
    expect(countByClass(restante)).toEqual({'Black-Fold-Table': 1, efficientdet_lite2_61: 1});
  });
  it('mantem estado original e descarta o redo ao editar apos undo', () => {
    const initial = [table];
    let h = createEditorHistory(initial);
    const added = editAtPoint(h.present, 'add', {x: 280, y: 300}, rect, INITIAL_TRANSFORM, cls);
    h = editorReducer(h, {type: 'replace', detections: added});
    expect(h.present).toHaveLength(2);
    h = editorReducer(h, {type: 'undo'});
    expect(h.present).toEqual(initial);
    expect(editorReducer(h, {type: 'redo'}).present).toEqual(added);
    h = editorReducer(h, {type: 'replace', detections: []});
    expect(h.future).toEqual([]);
    expect(initial).toEqual([table]);
  });
  it('remove o marcador ao tocar sua borda visível com zoom alto', () => {
    const t = {scale: 8, x: 0, y: 0};
    const center = imageToViewport({x: 0.4, y: 0.5}, rect, t);
    expect(editAtPoint([table], 'remove', {x: center.x + 30, y: center.y}, rect, t, null, 90)).toEqual([]);
  });
  it('nao esconde divergencia por classe quando total se mantem', () => {
    const ia = {'Black-Fold-Table': 5, Gradil: 5};
    const confirmada = {'Black-Fold-Table': 4, Gradil: 6};
    expect(totalOf(ia)).toBe(totalOf(confirmada));
    expect(maxDivergence(ia, confirmada)).toBe(20);
    expect(divergenceByClass({}, {Gradil: 2})).toEqual({Gradil: 100});
    expect(divergenceByClass({Gradil: 1}, {})).toEqual({Gradil: 100});
    expect(maxDivergence({Gradil: 25}, {Gradil: 18})).toBe(28);
  });

  it('remove exatamente o marcador deslocado pelo zigzag ao tocar em sua pílula visual', () => {
    const portraitRect = {x: 0, y: 0, width: 600, height: 800};
    const denseStack: Detection[] = Array.from({length: 10}, (_, i) => ({
      box: {x: 0.48, y: 0.42 - i * 0.008 - 0.01, width: 0.04, height: 0.02},
      score: 0.9,
      classId: 3,
      label: 'table_joint',
      guideFrom: [{x: 0.56, y: 0.42 - i * 0.008}],
    }));
    const layout = computeMarkerLayout(denseStack, {
      canvasWidth: portraitRect.width,
      canvasHeight: portraitRect.height,
      cameraPitch: 75,
      mode: 'zigzag',
    });
    const targetItem = layout.find(it => it.lane !== 0)!;
    const tapPt = imageToViewport({x: targetItem.badgeX, y: targetItem.badgeY}, portraitRect, INITIAL_TRANSFORM);
    const updated = editAtPoint(denseStack, 'remove', tapPt, portraitRect, INITIAL_TRANSFORM, null, 75, undefined, 'zigzag');
    expect(updated).toHaveLength(9);
    expect(updated).not.toContain(denseStack[targetItem.index]);
  });

  it('usa markerScale no hit-test de remoção ao aumentar o marcador', () => {
    const center = imageToViewport({x: 0.4, y: 0.5}, rect, INITIAL_TRANSFORM);
    const defaultSize = markerBadge(0.5, 1, null, 1);
    const enlargedSize = markerBadge(0.5, 1, null, 2.2);
    expect(enlargedSize.width).toBeGreaterThan(defaultSize.width);
    expect(
      editAtPoint([table], 'remove', {x: center.x + enlargedSize.width * 0.4, y: center.y}, rect, INITIAL_TRANSFORM, null, null, undefined, 'zigzag', 2.2),
    ).toEqual([]);
  });
});
