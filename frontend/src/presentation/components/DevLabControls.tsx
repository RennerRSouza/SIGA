import React from 'react';
import { StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import {
  AnalysisMethod,
  DevAnalysisOptions,
  MODEL_CATALOG,
  ModelKey,
  SahiMode,
} from '../../core/ai/devLabConfig';

interface DevLabControlsProps {
  options: DevAnalysisOptions;
  onChange: (patch: Partial<DevAnalysisOptions>) => void;
  compact?: boolean;
}

const SCORE_PRESETS = [0.15, 0.25, 0.35];

export const DevLabControls: React.FC<DevLabControlsProps> = ({
  options,
  onChange,
  compact = false,
}) => {
  const selectModel = (modelKey: ModelKey) => onChange({ modelKey });

  const selectMethod = (
    method: AnalysisMethod,
    sahiPatch?: { mode: SahiMode; gridRows: 2 | 3; gridCols: 2 | 3 },
  ) => {
    if (sahiPatch) {
      onChange({
        method,
        sahi: { ...options.sahi, ...sahiPatch },
      });
    } else {
      onChange({ method });
    }
  };

  const isSahi2x2 = options.method === 'sahi' && options.sahi.mode === '2x2';
  const isSahiTop3x2 = options.method === 'sahi' && options.sahi.mode === 'top3x2';
  const isSahi3x3 = options.method === 'sahi' && options.sahi.mode === '3x3';

  return (
    <View style={[styles.card, compact && styles.cardCompact]}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>SIGA Dev Lab — Configuração de Análise</Text>
        <Text style={styles.badge}>DEV</Text>
      </View>

      <Text style={styles.sectionLabel}>Modelo de IA</Text>
      <View style={styles.chipRow}>
        {(['yolo26s', 'yolo26n'] as ModelKey[]).map(key => {
          const active = options.modelKey === key;
          const info = MODEL_CATALOG[key];
          return (
            <TouchableOpacity
              key={key}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => selectModel(key)}
              activeOpacity={0.8}>
              <Text style={[styles.chipTitle, active && styles.chipTitleActive]}>
                {info.shortLabel}
              </Text>
              {!compact && (
                <Text style={[styles.chipSub, active && styles.chipSubActive]}>
                  {info.description}
                </Text>
              )}
            </TouchableOpacity>
          );
        })}
      </View>

      <Text style={styles.sectionLabel}>Método de Análise</Text>
      <View style={styles.methodGrid}>
        <TouchableOpacity
          style={[styles.chipMethod, options.method === 'standard' && styles.chipActive]}
          onPress={() => selectMethod('standard')}
          activeOpacity={0.8}>
          <Text
            style={[
              styles.chipTitle,
              options.method === 'standard' && styles.chipTitleActive,
            ]}>
            Standard (640)
          </Text>
          {!compact && (
            <Text
              style={[
                styles.chipSub,
                options.method === 'standard' && styles.chipSubActive,
              ]}>
              1 passada
            </Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chipMethod, isSahi2x2 && styles.chipActive]}
          onPress={() => selectMethod('sahi', { mode: '2x2', gridRows: 2, gridCols: 2 })}
          activeOpacity={0.8}>
          <Text style={[styles.chipTitle, isSahi2x2 && styles.chipTitleActive]}>
            SAHI 2×2
          </Text>
          {!compact && (
            <Text style={[styles.chipSub, isSahi2x2 && styles.chipSubActive]}>
              4 tiles + full
            </Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chipMethod, isSahiTop3x2 && styles.chipActive]}
          onPress={() => selectMethod('sahi', { mode: 'top3x2', gridRows: 3, gridCols: 2 })}
          activeOpacity={0.8}>
          <Text style={[styles.chipTitle, isSahiTop3x2 && styles.chipTitleActive]}>
            SAHI Topo 3×2
          </Text>
          {!compact && (
            <Text style={[styles.chipSub, isSahiTop3x2 && styles.chipSubActive]}>
              6 topo + 2 base + full
            </Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.chipMethod, isSahi3x3 && styles.chipActive]}
          onPress={() => selectMethod('sahi', { mode: '3x3', gridRows: 3, gridCols: 3 })}
          activeOpacity={0.8}>
          <Text style={[styles.chipTitle, isSahi3x3 && styles.chipTitleActive]}>
            SAHI 3×3
          </Text>
          {!compact && (
            <Text style={[styles.chipSub, isSahi3x3 && styles.chipSubActive]}>
              9 tiles + full
            </Text>
          )}
        </TouchableOpacity>
      </View>

      <Text style={styles.sectionLabel}>Confiança mínima (Score Threshold)</Text>
      <View style={styles.chipRow}>
        {SCORE_PRESETS.map(val => {
          const active = Math.abs(options.scoreThreshold - val) < 0.001;
          return (
            <TouchableOpacity
              key={val}
              style={[styles.chipSmall, active && styles.chipActive]}
              onPress={() => onChange({ scoreThreshold: val })}
              activeOpacity={0.8}>
              <Text style={[styles.chipTitle, active && styles.chipTitleActive]}>
                {val.toFixed(2)}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <View style={styles.togglesGrid}>
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>Pós-proc. filas 3D (tableRowFilter)</Text>
          <Switch
            value={options.enableRowFilter}
            onValueChange={v => onChange({ enableRowFilter: v })}
          />
        </View>
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>Validar assumidos por parafuso</Text>
          <Switch
            value={options.enableScrewVerification}
            onValueChange={v => onChange({ enableScrewVerification: v })}
          />
        </View>
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>Padding cinza 114 (padrão YOLO)</Text>
          <Switch
            value={options.letterboxGray114}
            onValueChange={v => onChange({ letterboxGray114: v })}
          />
        </View>
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>Exibir boxes brutas da IA</Text>
          <Switch
            value={options.showRawBoxes}
            onValueChange={v => onChange({ showRawBoxes: v })}
          />
        </View>
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>Exibir filas e assumidos s/ IA</Text>
          <Switch
            value={options.showRowDiagnostics}
            onValueChange={v => onChange({ showRowDiagnostics: v })}
          />
        </View>
      </View>

      <Text style={styles.sectionLabel}>Layout dos Números</Text>
      <View style={styles.chipRow}>
        <TouchableOpacity
          style={[styles.chipSmall, options.markerLayoutMode === 'zigzag' && styles.chipActive]}
          onPress={() => onChange({ markerLayoutMode: 'zigzag' })}
          activeOpacity={0.8}>
          <Text
            style={[
              styles.chipTitle,
              options.markerLayoutMode === 'zigzag' && styles.chipTitleActive,
            ]}>
            Zigzag (Anti-sobrep.)
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.chipSmall, options.markerLayoutMode === 'straight' && styles.chipActive]}
          onPress={() => onChange({ markerLayoutMode: 'straight' })}
          activeOpacity={0.8}>
          <Text
            style={[
              styles.chipTitle,
              options.markerLayoutMode === 'straight' && styles.chipTitleActive,
            ]}>
            Linha reta
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#0F172A',
    borderRadius: 14,
    padding: 14,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#1E293B',
  },
  cardCompact: {
    marginBottom: 8,
    padding: 12,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  title: {
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '700',
  },
  badge: {
    backgroundColor: '#F59E0B',
    color: '#0F172A',
    fontSize: 10,
    fontWeight: '800',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  sectionLabel: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 8,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  chipRow: {
    flexDirection: 'row',
    gap: 8,
  },
  methodGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    flex: 1,
    backgroundColor: '#1E293B',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  chipMethod: {
    width: '48%',
    flexGrow: 1,
    backgroundColor: '#1E293B',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  chipSmall: {
    flex: 1,
    backgroundColor: '#1E293B',
    borderRadius: 8,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  chipActive: {
    backgroundColor: '#2563EB',
    borderColor: '#60A5FA',
  },
  chipTitle: {
    color: '#E2E8F0',
    fontSize: 12,
    fontWeight: '700',
  },
  chipTitleActive: {
    color: '#FFFFFF',
  },
  chipSub: {
    color: '#94A3B8',
    fontSize: 10,
    marginTop: 2,
  },
  chipSubActive: {
    color: '#DBEAFE',
  },
  togglesGrid: {
    marginTop: 10,
    gap: 4,
  },
  toggleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 2,
  },
  toggleLabel: {
    color: '#CBD5E1',
    fontSize: 12,
    flex: 1,
    paddingRight: 8,
  },
});
