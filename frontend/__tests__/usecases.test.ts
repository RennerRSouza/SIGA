import {Detection} from '../src/domain/entities/Detection';
import {ContarObjetos} from '../src/domain/usecases/ContarObjetos';
import {SalvarContagem} from '../src/domain/usecases/SalvarContagem';

const det = (label: string): Detection => ({
  box: {x: 0, y: 0, width: 0.1, height: 0.1},
  score: 0.9,
  classId: 0,
  label,
});

describe('ContarObjetos', () => {
  it('agrega total e por classe', async () => {
    const uc = new ContarObjetos({detect: async () => [det('cadeira'), det('cadeira'), det('mesa')]});
    const r = await uc.execute('file://x.jpg');
    expect(r.total).toBe(3);
    expect(r.porClasse).toEqual({cadeira: 2, mesa: 1});
  });

  it('oculta Brown-Fold-Table das marcacoes e contagem sem afetar table_joint ou demais classes', async () => {
    const uc = new ContarObjetos({
      detect: async () => [
        det('Brown-Fold-Table'),
        det('Brown-Fold-Table'),
        det('table_joint'),
        det('table_joint'),
        det('Black-Fold-Table'),
        det('Gradil'),
      ],
    });
    const r = await uc.execute('file://x.jpg');
    expect(r.detections.map(d => d.label)).toEqual([
      'table_joint',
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
});

describe('SalvarContagem', () => {
  const resultado = {detections: [], porClasse: {}, total: 2, duracaoMs: 1};

  it('persiste com metadados corretos', async () => {
    const salvar = jest.fn();
    const uc = new SalvarContagem({salvar, listar: async () => []}, () => 'id-1', 'v0.1');
    const c = await uc.execute({imageUri: 'file://x.jpg', resultado, totalConfirmado: 3});
    expect(salvar).toHaveBeenCalledWith(expect.objectContaining({id: 'id-1', totalDetectado: 2, totalConfirmado: 3}));
    expect(c.sincronizado).toBe(false);
  });

  it('rejeita total negativo', async () => {
    const uc = new SalvarContagem({salvar: jest.fn(), listar: async () => []}, () => 'x', 'v');
    await expect(uc.execute({imageUri: 'u', resultado, totalConfirmado: -1})).rejects.toThrow();
  });
});
