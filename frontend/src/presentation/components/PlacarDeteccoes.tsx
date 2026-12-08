import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import {groupObjectCounts, objectDisplayName} from '../utils/objectCounts';
import {buildMarkerColorMap, markerColor} from './DetectionMarkerLayer';

type ContagemResultado = {
  porClasse: Record<string, number>;
  total: number;
  duracaoMs: number;
  inferenceMs?: number;
  postprocessMs?: number;
};

interface PlacarProps {
  resultado: ContagemResultado | null;
  colorMap?: ReadonlyMap<string, string>;
}

export const PlacarDeteccoes: React.FC<PlacarProps> = ({ resultado, colorMap }) => {
  if (!resultado) return null;

  const grouped = groupObjectCounts(resultado.porClasse);
  const resolvedColorMap = colorMap ?? buildMarkerColorMap(grouped.map(([classe]) => classe));

  return (
    <View style={styles.container}>
      <Text style={styles.titulo}>Resultados Detalhados</Text>
      
      {grouped.map(([classe, quantidade]) => (
        <View key={classe} style={styles.linhaClasse}>
          <View style={styles.classeComCor}>
            <View style={[styles.corDot, {backgroundColor: markerColor(classe, resolvedColorMap)}]} />
            <Text style={styles.textoClasse}>{objectDisplayName(classe)}</Text>
          </View>
          <Text style={styles.textoQuantidade}>{quantidade}</Text>
        </View>
      ))}
      
      <View style={styles.divisor} />
      
      <View style={styles.linhaClasse}>
        <Text style={styles.textoTotal}>TOTAL</Text>
        <Text style={styles.textoTotal}>{resultado.total}</Text>
      </View>
      
      <Text style={styles.textoTempo}>
        IA: {(resultado.inferenceMs ?? resultado.duracaoMs).toFixed(1)} ms · Pós-processamento:{' '}
        {(resultado.postprocessMs ?? 0).toFixed(1)} ms · Total: {resultado.duracaoMs.toFixed(1)} ms
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#1A202C',
    padding: 16,
    borderRadius: 12,
    marginTop: 8,
    width: '100%',
  },
  titulo: {
    color: '#A0AEC0',
    fontSize: 12,
    fontWeight: 'bold',
    marginBottom: 12,
    textTransform: 'uppercase',
  },
  linhaClasse: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  classeComCor: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  corDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  textoClasse: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '500',
  },
  textoQuantidade: {
    color: '#48BB78',
    fontSize: 14,
    fontWeight: 'bold',
  },
  divisor: {
    height: 1,
    backgroundColor: '#4A5568',
    marginVertical: 10,
  },
  textoTotal: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: 'bold',
  },
  textoTempo: {
    color: '#F6E05E',
    fontSize: 10,
    marginTop: 8,
    textAlign: 'right',
  },
});
