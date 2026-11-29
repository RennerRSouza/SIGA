import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import type {TableRowFilterDiagnostics} from '../../core/ai/tableRowFilter';
import type {Detection} from '../../domain/entities/Detection';
import {markerColor} from './DetectionMarkerLayer';

const ROW_STATUS_COLOR: Record<string, string> = {
  paired_primary: '#22C55E',
  paired_secondary: '#38BDF8',
  unpaired: '#F97316',
  discarded_micro_row: '#EF4444',
};

export interface DetectionDiagnosticLayerProps {
  width: number;
  height: number;
  rawDetections?: Detection[];
  diagnostics?: TableRowFilterDiagnostics;
  showRawBoxes?: boolean;
  showRowDiagnostics?: boolean;
}

export function DetectionDiagnosticLayer({
  width,
  height,
  rawDetections,
  diagnostics,
  showRawBoxes = false,
  showRowDiagnostics = false,
}: DetectionDiagnosticLayerProps) {
  if (width <= 0 || height <= 0 || (!showRawBoxes && !showRowDiagnostics)) {
    return null;
  }

  const allRows = diagnostics
    ? [...diagnostics.cleanRows, ...diagnostics.discardedMicroRows]
    : [];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {showRawBoxes &&
        rawDetections?.map((det, idx) => (
          <View
            key={`raw-${idx}`}
            style={[
              styles.rawBox,
              {
                left: det.box.x * width,
                top: det.box.y * height,
                width: Math.max(4, det.box.width * width),
                height: Math.max(4, det.box.height * height),
                borderColor: markerColor(det.label),
              },
            ]}
          />
        ))}

      {showRowDiagnostics &&
        diagnostics && (
          <>
            {allRows.map((row, idx) => {
              const x1 = row.lineStart.x * width;
              const y1 = row.lineStart.y * height;
              const x2 = row.lineEnd.x * width;
              const y2 = row.lineEnd.y * height;
              const dx = x2 - x1;
              const dy = y2 - y1;
              const length = Math.hypot(dx, dy);
              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2;
              const color = ROW_STATUS_COLOR[row.status] ?? '#FFFFFF';

              return (
                <React.Fragment key={`diag-row-${row.id}-${idx}`}>
                  {length >= 2 && (
                    <View
                      style={[
                        styles.rowDiagLine,
                        {
                          width: length,
                          left: midX - length / 2,
                          top: midY - 1,
                          backgroundColor: color,
                          transform: [{rotate: `${Math.atan2(dy, dx)}rad`}],
                        },
                      ]}
                    />
                  )}
                  <View
                    style={[
                      styles.rowTag,
                      {
                        left: Math.max(2, x1 - 12),
                        top: Math.max(2, y1 - 14),
                        borderColor: color,
                      },
                    ]}>
                    <Text style={[styles.rowTagText, {color}]}>
                      {row.status === 'discarded_micro_row'
                        ? `X${Math.abs(row.id)}`
                        : `R${row.id}`}
                    </Text>
                  </View>
                </React.Fragment>
              );
            })}

            {diagnostics.rejectedAssumedSlots.map((rej, idx) => (
              <View
                key={`rej-${idx}`}
                style={[
                  styles.rejectedMark,
                  {
                    left: rej.cx * width - 5,
                    top: rej.cy * height - 5,
                  },
                ]}
              />
            ))}
          </>
        )}
    </View>
  );
}

const styles = StyleSheet.create({
  rawBox: {
    position: 'absolute',
    borderWidth: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    zIndex: 1,
  },
  rowDiagLine: {
    position: 'absolute',
    height: 2,
    opacity: 0.88,
    zIndex: 1,
  },
  rowTag: {
    position: 'absolute',
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 3,
    zIndex: 2,
  },
  rowTagText: {
    fontSize: 9,
    fontWeight: '800',
  },
  rejectedMark: {
    position: 'absolute',
    width: 10,
    height: 10,
    borderRadius: 2,
    borderWidth: 1.5,
    borderColor: '#FACC15',
    backgroundColor: 'rgba(250, 204, 21, 0.25)',
    transform: [{rotate: '45deg'}],
    zIndex: 2,
  },
});
