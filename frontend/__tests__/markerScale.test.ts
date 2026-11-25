import {
  calcularFatorEscala,
  calcularTamanhoMarcador,
  calcularTamanhoMarcadorProgressivo,
} from '../src/core/ai/markerScale';

describe('markerScale (POS-S3-13)', () => {
  it('sem ângulo (galeria) mantém tamanho base no método legado', () => {
    expect(calcularFatorEscala(null)).toBe(1);
    expect(calcularFatorEscala(undefined)).toBe(1);
    expect(calcularTamanhoMarcador(null)).toBe(10);
  });

  it('visão de topo (pitch ~0) mantém 100%', () => {
    expect(calcularFatorEscala(0)).toBe(1);
    expect(calcularFatorEscala(15)).toBe(1);
  });

  it('visão oblíqua (pitch ~90) usa fator mínimo', () => {
    expect(calcularFatorEscala(90)).toBe(0.5);
    expect(calcularFatorEscala(-90)).toBe(0.5);
    expect(calcularTamanhoMarcador(90)).toBe(5);
  });

  it('é simétrico e decresce monotonicamente', () => {
    expect(calcularFatorEscala(-45)).toBe(calcularFatorEscala(45));
    expect(calcularFatorEscala(30)).toBeGreaterThan(calcularFatorEscala(60));
  });

  it('ignora valores inválidos', () => {
    expect(calcularFatorEscala(NaN)).toBe(1);
  });

  it('em ângulo 75° reduz progressivamente de 10px na base (y=1) até 5px no topo (y=0)', () => {
    expect(calcularTamanhoMarcadorProgressivo(1.0, 75)).toBe(10);
    expect(calcularTamanhoMarcadorProgressivo(0.5, 75)).toBe(8);
    expect(calcularTamanhoMarcadorProgressivo(0.0, 75)).toBe(5);
  });

  it('em fotos da galeria (pitch null) aplica a mesma redução progressiva 10px -> 5px', () => {
    expect(calcularTamanhoMarcadorProgressivo(1.0, null)).toBe(10);
    expect(calcularTamanhoMarcadorProgressivo(0.5, null)).toBe(8);
    expect(calcularTamanhoMarcadorProgressivo(0.0, null)).toBe(5);
  });

  it('em visão de topo (0°) tem variação mínima entre base e topo', () => {
    expect(calcularTamanhoMarcadorProgressivo(1.0, 0)).toBe(10);
    expect(calcularTamanhoMarcadorProgressivo(0.0, 0)).toBe(9);
  });
});
