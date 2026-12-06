import React from 'react';
import {StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import {useDevAnalysisOptions} from '../../core/ai/devLabConfig';
import {DENSITY_LABELS, MODEL_LABELS} from '../utils/analysisLabels';

interface Props {
  variant?: 'dark' | 'light';
  hint?: string;
}

const MODEL_KEYS = ['yolo26s', 'yolo26n'] as const;
const DENSITY_KEYS = ['standard', '2x2', 'top3x2'] as const;

export function AnalysisOptionsBar({variant = 'dark', hint}: Props) {
  const [devOptions, updateDevOptions] = useDevAnalysisOptions();
  const activeDensity = devOptions.method === 'standard' ? 'standard' : devOptions.sahi.mode;
  const isLight = variant === 'light';

  const selectDensity = (key: (typeof DENSITY_KEYS)[number]) => {
    if (key === 'standard') {
      updateDevOptions({method: 'standard'});
      return;
    }
    const grid = key === 'top3x2'
      ? {gridRows: 3 as const, gridCols: 2 as const}
      : {gridRows: 2 as const, gridCols: 2 as const};
    updateDevOptions({
      method: 'sahi',
      sahi: {...devOptions.sahi, mode: key, ...grid},
    });
  };

  return (
    <View style={[styles.container, isLight && styles.containerLight]}>
      <View style={styles.optionRow}>
        <Text style={[styles.optionLabel, isLight && styles.optionLabelLight]}>Modelo</Text>
        <View style={styles.optionChips}>
          {MODEL_KEYS.map(key => {
            const active = devOptions.modelKey === key;
            return (
              <TouchableOpacity
                key={key}
                accessibilityRole="button"
                accessibilityState={{selected: active}}
                style={[styles.chip, isLight && styles.chipLight, active && styles.chipActive]}
                onPress={() => updateDevOptions({modelKey: key})}
                activeOpacity={0.8}>
                <Text style={[styles.chipText, isLight && styles.chipTextLight, active && styles.chipTextActive]}>
                  {MODEL_LABELS[key]}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      <View style={styles.optionRow}>
        <Text style={[styles.optionLabel, isLight && styles.optionLabelLight]}>Densidade de objetos</Text>
        <View style={styles.optionChips}>
          {DENSITY_KEYS.map(key => {
            const active = activeDensity === key;
            return (
              <TouchableOpacity
                key={key}
                accessibilityRole="button"
                accessibilityState={{selected: active}}
                style={[styles.chip, isLight && styles.chipLight, active && styles.chipActive]}
                onPress={() => selectDensity(key)}
                activeOpacity={0.8}>
                <Text style={[styles.chipText, isLight && styles.chipTextLight, active && styles.chipTextActive]}>
                  {DENSITY_LABELS[key]}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {!!hint && <Text style={[styles.hint, isLight && styles.hintLight]}>{hint}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderRadius: 10,
    padding: 10,
  },
  containerLight: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  optionRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  optionLabel: {color: '#CBD5E1', fontSize: 11, fontWeight: '700', width: 72},
  optionLabelLight: {color: '#475569'},
  optionChips: {flex: 1, flexDirection: 'row', gap: 6},
  chip: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 4,
    borderRadius: 7,
    alignItems: 'center',
    backgroundColor: '#1E293B',
  },
  chipLight: {
    backgroundColor: '#F1F5F9',
  },
  chipActive: {
    backgroundColor: '#2563EB',
  },
  chipText: {color: '#CBD5E1', fontSize: 12, fontWeight: '700', textAlign: 'center'},
  chipTextLight: {color: '#334155'},
  chipTextActive: {color: '#FFFFFF'},
  hint: {color: '#94A3B8', fontSize: 11},
  hintLight: {color: '#64748B'},
});
