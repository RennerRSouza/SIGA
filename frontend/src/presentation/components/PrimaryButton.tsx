import React from 'react';
import {Pressable, StyleSheet, Text} from 'react-native';
import {theme} from '../../core/theme';

interface Props {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'ghost';
}

export function PrimaryButton({label, onPress, disabled, variant = 'primary'}: Props) {
  const isGhost = variant === 'ghost';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[styles.base, isGhost ? styles.ghost : styles.primary, disabled && styles.disabled]}>
      <Text style={[styles.text, isGhost ? styles.textGhost : styles.textPrimary]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {paddingVertical: 14, paddingHorizontal: theme.spacing.lg, borderRadius: theme.radius.md, alignItems: 'center'},
  primary: {backgroundColor: theme.colors.primary},
  ghost: {backgroundColor: theme.colors.surface},
  disabled: {opacity: 0.5},
  text: {fontSize: theme.font.body, fontWeight: '600'},
  textPrimary: {color: '#FFFFFF'},
  textGhost: {color: theme.colors.text},
});