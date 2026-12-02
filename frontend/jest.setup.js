/* eslint-env jest */

jest.mock('react-native-view-shot', () => ({
  captureRef: jest.fn(),
  releaseCapture: jest.fn(),
}));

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
  open: jest.fn(() => {
    const execute = jest.fn().mockResolvedValue({rows: {_array: []}});
    return {
      execute,
      executeAsync: execute,
      transaction: jest.fn(async callback => callback({execute})),
      close: jest.fn(),
    };
  }),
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
  launchImageLibrary: jest.fn(() => Promise.resolve({didCancel: true})),
  launchCamera: jest.fn(() => Promise.resolve({didCancel: true})),
}));

jest.mock('react-native-fs', () => ({
  DocumentDirectoryPath: '/mock/documents',
  CachesDirectoryPath: '/mock/caches',
  TemporaryDirectoryPath: '/mock/temp',
  exists: jest.fn().mockResolvedValue(true),
  readFile: jest.fn().mockResolvedValue(''),
  writeFile: jest.fn().mockResolvedValue(undefined),
  unlink: jest.fn().mockResolvedValue(undefined),
  mkdir: jest.fn().mockResolvedValue(undefined),
  copyFile: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('react-native-sensors', () => ({
  accelerometer: {subscribe: jest.fn(() => ({unsubscribe: jest.fn()}))},
  gyroscope: {subscribe: jest.fn(() => ({unsubscribe: jest.fn()}))},
  setUpdateIntervalForType: jest.fn(),
  SensorTypes: {accelerometer: 'accelerometer', gyroscope: 'gyroscope'},
}));

jest.mock('react-native-worklets', () => ({
  createSerializable: jest.fn(v => v),
  createWorkletRuntime: jest.fn(),
  runOnJS: jest.fn(fn => fn),
  runOnUI: jest.fn(fn => fn),
}));

jest.mock('react-native-reanimated', () => {
  const {View} = require('react-native');
  return {
    __esModule: true,
    default: {
      View,
      Text: View,
      Image: View,
      ScrollView: View,
      createAnimatedComponent: Component => Component,
    },
    useSharedValue: jest.fn(init => ({value: init})),
    useAnimatedStyle: jest.fn(cb => cb()),
    withTiming: jest.fn(v => v),
    withSpring: jest.fn(v => v),
    runOnJS: jest.fn(fn => fn),
  };
});
