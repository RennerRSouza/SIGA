import React from 'react';
import {Text, TextInput, TouchableOpacity} from 'react-native';
import {launchCamera} from 'react-native-image-picker';
import renderer from 'react-test-renderer';
import {resetDevAnalysisOptions} from '../src/core/ai/devLabConfig';
import {container} from '../src/core/di/container';
import {PrimaryButton} from '../src/presentation/components/PrimaryButton';
import {markerColor} from '../src/presentation/components/DetectionMarkerLayer';
import {CameraScreen} from '../src/presentation/screens/CameraScreen';
import {ResultScreen} from '../src/presentation/screens/ResultScreen';

function extractTexts(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(node => {
    const ch = node.props.children;
    return Array.isArray(ch) ? ch.join('') : String(ch);
  });
}

function findButtonByText(tree: renderer.ReactTestRenderer, label: string) {
  const primary = tree.root.findAllByType(PrimaryButton).find(btn => btn.props.label === label);
  if (primary) return primary;
  return tree.root.findAllByType(TouchableOpacity).find(btn =>
    btn.findAllByType(Text).some(t => {
      const ch = t.props.children;
      return (Array.isArray(ch) ? ch.join('') : String(ch)) === label;
    }),
  );
}

describe('alinhamento Câmera/Galeria e múltipla seleção de objetos', () => {
  beforeEach(() => {
    resetDevAnalysisOptions();
    (launchCamera as jest.Mock).mockReset();
    (launchCamera as jest.Mock).mockResolvedValue({didCancel: true});
  });

  it('abre câmera nativa automaticamente sem initialImageUri, exibe prévia com AnalysisOptionsBar e navega com tarefa/GPS null-safe', async () => {
    (launchCamera as jest.Mock).mockResolvedValueOnce({
      assets: [{uri: 'file:///nativa.jpg'}],
    });
    const navigate = jest.fn();
    const goBack = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      tree = renderer.create(
        <CameraScreen
          navigation={{navigate, goBack} as any}
          route={{
            key: 'Camera',
            name: 'Camera',
            params: {tarefa: {tarefaId: 7, titulo: 'Entrega Teste', etapa: 'ENTREGA'}},
          } as any}
        />,
      );
    });
    try {
      expect(launchCamera).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaType: 'photo',
          saveToPhotos: false,
        }),
      );
      const textos = extractTexts(tree);
      expect(textos).toContain('Modelo');
      expect(textos).toContain('Densidade de objetos');
      expect(textos).toContain('Nova foto');
      expect(textos).toContain('Analisar Imagem');

      const analyzeBtn = findButtonByText(tree, 'Analisar Imagem');
      await renderer.act(async () => { analyzeBtn!.props.onPress(); });
      expect(navigate).toHaveBeenCalledWith(
        'Resultado',
        expect.objectContaining({
          imageUri: 'file:///nativa.jpg',
          cameraPitch: null,
          cameraRoll: null,
          tarefa: expect.objectContaining({tarefaId: 7, etapa: 'ENTREGA'}),
        }),
      );
    } finally {
      await renderer.act(async () => { tree.unmount(); });
    }
  });

  it('exibe fallback com botões de câmera, galeria e voltar ao cancelar a câmera nativa', async () => {
    (launchCamera as jest.Mock).mockResolvedValueOnce({didCancel: true});
    const navigate = jest.fn();
    const goBack = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      tree = renderer.create(
        <CameraScreen
          navigation={{navigate, goBack} as any}
          route={{key: 'Camera', name: 'Camera'} as any}
        />,
      );
    });
    try {
      const textos = extractTexts(tree);
      expect(textos).toContain('Abrir câmera');
      expect(textos).toContain('Escolher da galeria');
      expect(textos).toContain('Voltar');

      const backBtn = findButtonByText(tree, 'Voltar');
      await renderer.act(async () => { backBtn!.props.onPress(); });
      expect(goBack).toHaveBeenCalledTimes(1);
    } finally {
      await renderer.act(async () => { tree.unmount(); });
    }
  });

  it('abre pré-visualização com opções de modelo e densidade ao receber imagem da galeria sem pedir câmera', async () => {
    const navigate = jest.fn();
    const goBack = jest.fn();
    let tree!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      tree = renderer.create(
        <CameraScreen
          navigation={{navigate, goBack} as any}
          route={{key: 'Camera', name: 'Camera', params: {initialImageUri: 'file:///galeria.jpg'}} as any}
        />,
      );
    });
    try {
      const textos = extractTexts(tree);
      expect(textos).toContain('Modelo');
      expect(textos).toContain('Mais precisão');
      expect(textos).toContain('Mais velocidade');
      expect(textos).toContain('Densidade de objetos');
      expect(textos).toContain('Baixa');
      expect(textos).toContain('Média');
      expect(textos).toContain('Alta');
      expect(textos).toContain('Voltar');
      expect(textos).toContain('Analisar Imagem');

      const speedBtn = findButtonByText(tree, 'Mais velocidade');
      const highBtn = findButtonByText(tree, 'Alta');
      await renderer.act(async () => { speedBtn!.props.onPress(); });
      await renderer.act(async () => { highBtn!.props.onPress(); });

      const analyzeBtn = findButtonByText(tree, 'Analisar Imagem');
      await renderer.act(async () => { analyzeBtn!.props.onPress(); });
      expect(navigate).toHaveBeenCalledWith('Resultado', expect.objectContaining({
        imageUri: 'file:///galeria.jpg',
      }));

      const backBtn = findButtonByText(tree, 'Voltar');
      await renderer.act(async () => { backBtn!.props.onPress(); });
      expect(goBack).toHaveBeenCalledTimes(1);
    } finally {
      await renderer.act(async () => { tree.unmount(); });
    }
  });

  it('confirma ativo exclusivamente manual sem iniciar o detector', async () => {
    const cfg = jest.spyOn(container.configDs, 'carregarConfig').mockResolvedValue({
      serverUrl: 'https://siga.test', username: 'operador', password: '', deviceUuid: 'qa', deviceModel: 'Pixel', escopo: 'qa',
    });
    const catalogo = jest.spyOn(container.syncApi, 'listarAtivosDetectaveis').mockResolvedValue([
      {nome_classe: 'Toalha', codigo_yolo: '', somente_manual: true},
    ]);
    const regra = jest.spyOn(container.syncApi, 'sincronizarRegraOperacional').mockResolvedValue(null);
    const inferencia = jest.spyOn(container.contarObjetos, 'execute');
    let tree!: renderer.ReactTestRenderer;
    try {
      await renderer.act(async () => {
        tree = renderer.create(<ResultScreen navigation={{goBack: jest.fn()} as any}
          route={{params: {imageUri: 'file:///foto.jpg'}} as any} />);
      });
      const input = tree.root.findAllByType(TextInput).find(i => i.props.accessibilityLabel === 'Quantidade manual de Toalha')!;
      await renderer.act(async () => { input.props.onChangeText('2'); });
      await renderer.act(async () => { findButtonByText(tree, 'Confirmar quantidades manuais')!.props.onPress(); });
      expect(extractTexts(tree).join(' ')).toContain('Toalha (manual)');
      expect(inferencia).not.toHaveBeenCalled();
    } finally {
      await renderer.act(async () => tree.unmount());
      cfg.mockRestore();
      catalogo.mockRestore();
      regra.mockRestore();
      inferencia.mockRestore();
    }
  });

  it('permite selecionar múltiplos objetos no ResultScreen e exibi-los juntos no resultado', async () => {
    const carregarConfig = jest.spyOn(container.configDs, 'carregarConfig').mockResolvedValue({
      serverUrl: 'https://siga.test',
      username: '',
      password: '',
      deviceUuid: 'ANDROID-TEST',
      deviceModel: 'Pixel',
    });
    const executeSpy = jest.spyOn(container.contarObjetos, 'execute').mockResolvedValue({
      detections: [
        {box: {x: 0.2, y: 0.5, width: 0.04, height: 0.04}, score: 0.9, classId: 3, label: 'table_joint'},
        {box: {x: 0.6, y: 0.5, width: 0.05, height: 0.05}, score: 0.9, classId: 2, label: 'Gradil'},
      ],
      porClasse: {table_joint: 1, Gradil: 1},
      total: 2,
      duracaoMs: 120,
      inferenceMs: 90,
      postprocessMs: 30,
      modelKey: 'yolo26s',
      method: 'sahi',
      sahiMode: '2x2',
    });

    let tree!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      tree = renderer.create(
        <ResultScreen
          navigation={{goBack: jest.fn(), replace: jest.fn()} as any}
          route={{key: 'Resultado', name: 'Resultado', params: {imageUri: 'file:///foto.jpg'}} as any}
        />,
      );
    });

    try {
      let textos = extractTexts(tree);
      expect(textos).toContain('Quais objetos você quer contar?');
      expect(textos).toContain('Selecione ao menos 1 objeto');
      expect(textos).toContain('Mais precisão');
      expect(textos).toContain('Densidade de objetos');

      await renderer.act(async () => { findButtonByText(tree, 'Bistrô Marrom')!.props.onPress(); });
      await renderer.act(async () => { findButtonByText(tree, 'Gradil')!.props.onPress(); });

      textos = extractTexts(tree);
      expect(textos).toContain('Analisar (2 objetos)');
      expect(textos.some(t => t.includes('2 selecionado(s): Bistrô Marrom, Gradil'))).toBe(true);

      await renderer.act(async () => { findButtonByText(tree, 'Analisar (2 objetos)')!.props.onPress(); });

      expect(executeSpy).toHaveBeenCalledWith(
        'file:///foto.jpg',
        undefined,
        expect.anything(),
        [
          expect.objectContaining({codigo: 'mesa_bistro'}),
          expect.objectContaining({codigo: 'gradil'}),
        ],
      );

      textos = extractTexts(tree);
      expect(textos.some(t => t.includes('Bistrô Marrom, Gradil'))).toBe(true);
      expect(textos).toContain('Bistrô Marrom');
      expect(textos).toContain('Gradil');
      expect(textos).toContain('TOTAL');
    } finally {
      carregarConfig.mockRestore();
      executeSpy.mockRestore();
      await renderer.act(async () => { tree.unmount(); });
    }
  });

  it('atribui cores distintas e determinísticas para classes de EfficientDet', () => {
    expect(markerColor('table_joint')).toBe('#32CD32');
    expect(markerColor('Gradil')).toBe('#FF9500');
    const c1 = markerColor('efficientdet_lite2_0');
    const c2 = markerColor('efficientdet_lite2_0');
    expect(c1).toBe(c2);
    expect(c1).toMatch(/^#[0-9A-F]{6}$/i);
  });
});
