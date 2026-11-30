import { Detection } from '../src/domain/entities/Detection';
import { ContarObjetos } from '../src/domain/usecases/ContarObjetos';
import { SalvarContagem } from '../src/domain/usecases/SalvarContagem';

const det = (label: string): Detection => ({
  box: { x: 0, y: 0, width: 0.1, height: 0.1 },
  score: 0.9,
  classId: 0,
  label,
});

describe('ContarObjetos', () => {
  it('agrega total e por classe', async () => {
    const uc = new ContarObjetos({
      detect: async () => [
        { box: { x: 0.1, y: 0.5, width: 0.05, height: 0.05 }, score: 0.9, classId: 0, label: 'cadeira' },
        { box: { x: 0.4, y: 0.5, width: 0.05, height: 0.05 }, score: 0.9, classId: 0, label: 'cadeira' },
        { box: { x: 0.7, y: 0.5, width: 0.05, height: 0.05 }, score: 0.9, classId: 1, label: 'mesa' },
      ],
    });
    const r = await uc.execute('file://x.jpg');
    expect(r.total).toBe(3);
    expect(r.porClasse).toEqual({ cadeira: 2, mesa: 1 });
  });

  it('oculta Brown-Fold-Table das marcacoes e contagem sem afetar table_joint ou demais classes', async () => {
    const uc = new ContarObjetos({
      detect: async () => [
        det('Brown-Fold-Table'),
        det('Brown-Fold-Table'),
        { box: { x: 0.20, y: 0.60, width: 0.02, height: 0.02 }, score: 0.9, classId: 3, label: 'table_joint' },
        { box: { x: 0.34, y: 0.60, width: 0.02, height: 0.02 }, score: 0.9, classId: 3, label: 'table_joint' },
        { box: { x: 0.60, y: 0.60, width: 0.05, height: 0.05 }, score: 0.9, classId: 0, label: 'Black-Fold-Table' },
        { box: { x: 0.80, y: 0.60, width: 0.05, height: 0.05 }, score: 0.9, classId: 2, label: 'Gradil' },
      ],
    });
    const r = await uc.execute('file://x.jpg');
    expect(r.detections.map(d => d.label)).toEqual([
      'table_joint',
      'Black-Fold-Table',
      'Gradil',
    ]);
    expect(r.porClasse).toEqual({
      table_joint: 1,
      'Black-Fold-Table': 1,
      Gradil: 1,
    });
    expect(r.total).toBe(3);
  });

  it('retorna tempos separados de inferência, pós-processamento e total', async () => {
    const now = jest.spyOn(Date, 'now')
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(110)
      .mockReturnValueOnce(110)
      .mockReturnValueOnce(125)
      .mockReturnValueOnce(140);
    try {
      const uc = new ContarObjetos({detect: async () => []});
      const resultado = await uc.execute('file://x.jpg', undefined, {enableRowFilter: false});

      expect(resultado.inferenceMs).toBe(10);
      expect(resultado.postprocessMs).toBe(15);
      expect(resultado.duracaoMs).toBe(40);
    } finally {
      now.mockRestore();
    }
  });
});

describe('SalvarContagem', () => {
  const resultado = { detections: [], porClasse: {}, total: 2, duracaoMs: 1 };

  it('persiste com metadados corretos', async () => {
    const salvar = jest.fn();
    const uc = new SalvarContagem({ salvar, listar: async () => [] }, () => 'id-1', 'v0.1');
    const c = await uc.execute({ imageUri: 'file://x.jpg', resultado, totalConfirmado: 3 });
    expect(salvar).toHaveBeenCalledWith(expect.objectContaining({ id: 'id-1', totalDetectado: 2, totalConfirmado: 3 }));
    expect(c.sincronizado).toBe(false);
  });

  it('rejeita total negativo', async () => {
    const uc = new SalvarContagem({ salvar: jest.fn(), listar: async () => [] }, () => 'x', 'v');
    await expect(uc.execute({ imageUri: 'u', resultado, totalConfirmado: -1 })).rejects.toThrow();
  });
});
