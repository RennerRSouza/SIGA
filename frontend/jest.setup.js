/* eslint-env jest */

jest.mock('react-native-vision-camera', () => ({
  Camera: () => null,
  useCameraDevice: jest.fn(() => ({id: 'back'})),
  useCameraPermission: jest.fn(() => ({
    hasPermission: true,
    requestPermission: jest.fn().mockResolvedValue(true),
  })),
  usePhotoOutput: jest.fn(() => ({})),
}));

jest.mock('react-native-fast-tflite', () => ({
  loadTensorflowModel: jest.fn().mockResolvedValue({
    runSync: jest.fn(() => []),
  }),
}));

jest.mock('@op-engineering/op-sqlite', () => ({
  open: jest.fn(() => ({
    execute: jest.fn().mockResolvedValue({rows: {_array: []}}),
    executeAsync: jest.fn().mockResolvedValue({rows: {_array: []}}),
    close: jest.fn(),
  })),
}));

jest.mock('@react-native-community/geolocation', () => ({
  getCurrentPosition: jest.fn(),
  watchPosition: jest.fn(),
  clearWatch: jest.fn(),
  requestAuthorization: jest.fn(),
}));

jest.mock('react-native-gesture-handler', () => {
  const View = require('react-native').View;
  const createChainableGesture = () => {
    const g = {};
    g.onUpdate = () => g;
    g.onEnd = () => g;
    g.runOnJS = () => g;
    g.maxDuration = () => g;
    g.maxDistance = () => g;
    return g;
  };
  return {
    GestureHandlerRootView: View,
    GestureDetector: View,
    Gesture: {
      Pinch: createChainableGesture,
      Pan: createChainableGesture,
      Tap: createChainableGesture,
      Race: () => ({}),
      Simultaneous: () => ({}),
      Exclusive: () => ({}),
    },
  };
});

jest.mock('react-native-fs', () => ({
  DocumentDirectoryPath: '/mock/documents',
  mkdir: jest.fn().mockResolvedValue(undefined),
  copyFile: jest.fn().mockResolvedValue(undefined),
  readFile: jest.fn().mockResolvedValue(''),
  unlink: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@bam.tech/react-native-image-resizer', () => ({
  __esModule: true,
  default: {
    createResizedImage: jest.fn().mockResolvedValue({
      uri: 'file:///mock/resized.jpg',
      path: '/mock/resized.jpg',
      width: 640,
      height: 640,
      size: 1024,
    }),
  },
}));

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn().mockResolvedValue({didCancel: true}),
  launchCamera: jest.fn().mockResolvedValue({didCancel: true}),
}));

jest.mock('react-native-sensors', () => ({
  accelerometer: {
    subscribe: jest.fn(() => ({unsubscribe: jest.fn()})),
  },
  setUpdateIntervalForType: jest.fn(),
  SensorTypes: {accelerometer: 'accelerometer'},
}));

jest.mock('react-native-reanimated', () => {
  const {View} = require('react-native');
  return {
    __esModule: true,
    default: {
      View,
      createAnimatedComponent: (c: unknown) => c,
    },
    useSharedValue: jest.fn((v: unknown) => ({value: v})),
    useAnimatedStyle: jest.fn(() => ({})),
  };
});