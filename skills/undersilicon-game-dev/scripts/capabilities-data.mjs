// 权威真源快照（外部社区自包含，不依赖 control-panel 目录）
// 真源位置：control-panel/backend/devices/capabilities.js、registry.js、monitorSpec.js
// 包含全部 16 项设备能力、动作参数、事件、监控字段与 20 种设备类型映射。

export const CAPABILITIES = Object.freeze({
  shock: Object.freeze({
    key: 'shock',
    name: '电击控制',
    direction: 'output',
    value: null,
    actions: Object.freeze(['start', 'stop']),
    actionParams: Object.freeze({
      start: Object.freeze({
        voltage: Object.freeze({ type: 'number', min: 0, max: 100, default: 24 }),
      }),
      stop: Object.freeze({}),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
  strength: Object.freeze({
    key: 'strength',
    name: '强度控制',
    direction: 'output',
    value: null,
    actions: Object.freeze(['set', 'stop']),
    actionParams: Object.freeze({
      set: Object.freeze({
        value: Object.freeze({ type: 'number', min: 0, max: 255, default: 0 }),
      }),
      stop: Object.freeze({}),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
  vibration: Object.freeze({
    key: 'vibration',
    name: '震动控制',
    direction: 'output',
    value: null,
    actions: Object.freeze(['set', 'stop']),
    actionParams: Object.freeze({
      set: Object.freeze({
        value: Object.freeze({ type: 'number', min: 0, max: 100, default: 0 }),
      }),
      stop: Object.freeze({}),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
  suction: Object.freeze({
    key: 'suction',
    name: '吸吮控制',
    direction: 'output',
    value: null,
    actions: Object.freeze(['set', 'stop']),
    actionParams: Object.freeze({
      set: Object.freeze({
        value: Object.freeze({ type: 'number', min: 0, max: 100, default: 0 }),
      }),
      stop: Object.freeze({}),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
  lock: Object.freeze({
    key: 'lock',
    name: '锁控制',
    direction: 'output',
    value: null,
    actions: Object.freeze(['setOpen']),
    actionParams: Object.freeze({
      setOpen: Object.freeze({
        open: Object.freeze({ type: 'boolean', default: false }),
      }),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
  sphincterPressure: Object.freeze({
    key: 'sphincterPressure',
    name: '括约压力',
    direction: 'input',
    value: Object.freeze({ prop: 'pressure', watch: Object.freeze(['pressure']) }),
    actions: Object.freeze([]),
    actionParams: Object.freeze({}),
    events: Object.freeze(['pressureChange']),
    monitorData: Object.freeze([
      Object.freeze({ key: 'pressure', name: '压力', unit: 'kPa' }),
    ]),
  }),
  tiptoePressure: Object.freeze({
    key: 'tiptoePressure',
    name: '踮脚压力',
    direction: 'input',
    value: Object.freeze({ prop: 'pressure1', watch: Object.freeze(['pressure1']) }),
    actions: Object.freeze([]),
    actionParams: Object.freeze({}),
    events: Object.freeze(['pressureChange']),
    monitorData: Object.freeze([
      Object.freeze({ key: 'pressure1', name: '踮脚压力', unit: 'kPa' }),
    ]),
  }),
  distance: Object.freeze({
    key: 'distance',
    name: '距离检测',
    direction: 'bidirectional',
    value: Object.freeze({ prop: 'distance', watch: Object.freeze(['distance']) }),
    actions: Object.freeze(['configure']),
    actionParams: Object.freeze({
      configure: Object.freeze({
        lowBand: Object.freeze({ type: 'number', min: 0, max: 999999 }),
        highBand: Object.freeze({ type: 'number', min: 0, max: 999999 }),
        reportDelayMs: Object.freeze({ type: 'number', min: 0, max: 99999 }),
      }),
    }),
    events: Object.freeze(['enterLow', 'enterHigh']),
    monitorData: Object.freeze([
      Object.freeze({ key: 'distance', name: '距离', unit: 'mm' }),
    ]),
  }),
  buttonInput: Object.freeze({
    key: 'buttonInput',
    name: '按钮输入',
    direction: 'input',
    value: null,
    actions: Object.freeze([]),
    actionParams: Object.freeze({}),
    events: Object.freeze(['pressed', 'pushDown', 'pushUp']),
    monitorData: Object.freeze([
      Object.freeze({ key: 'button0', name: '脚踏1', unit: '状态' }),
      Object.freeze({ key: 'button1', name: '脚踏2', unit: '状态' }),
    ]),
  }),
  weight: Object.freeze({
    key: 'weight',
    name: '重量检测',
    direction: 'input',
    value: Object.freeze({ prop: 'weight', watch: Object.freeze(['weight']) }),
    actions: Object.freeze([]),
    actionParams: Object.freeze({}),
    events: Object.freeze(['weightChange']),
    monitorData: Object.freeze([
      Object.freeze({ key: 'weight', name: '重量', unit: 'g' }),
    ]),
  }),
  heartRate: Object.freeze({
    key: 'heartRate',
    name: '心率',
    direction: 'input',
    value: Object.freeze({ prop: 'heart_rate', watch: Object.freeze(['heart_rate']) }),
    actions: Object.freeze([]),
    actionParams: Object.freeze({}),
    events: Object.freeze(['heartRateChange', 'statusChange']),
    monitorData: Object.freeze([
      Object.freeze({ key: 'heart_rate', name: '心率', unit: 'bpm' }),
      Object.freeze({ key: 'hr_status', name: '状态', unit: '', chart: false }),
      Object.freeze({ key: 'hr_contact', name: '接触', unit: '', chart: false }),
      Object.freeze({ key: 'rr_interval', name: 'RR 间期', unit: 'ms', chart: false }),
      Object.freeze({ key: 'battery', name: '电量', unit: '%', chart: false }),
    ]),
  }),
  reporting: Object.freeze({
    key: 'reporting',
    name: '上报频率控制',
    direction: 'output',
    value: null,
    actions: Object.freeze(['setReportDelay']),
    actionParams: Object.freeze({
      setReportDelay: Object.freeze({
        ms: Object.freeze({ type: 'number', min: 0, max: 99999 }),
      }),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
  attitude: Object.freeze({
    key: 'attitude',
    name: '姿态感知',
    direction: 'bidirectional',
    value: Object.freeze({ prop: 'quat', watch: Object.freeze(['quat']) }),
    actions: Object.freeze(['startMagCalibration', 'endMagCalibration']),
    actionParams: Object.freeze({
      startMagCalibration: Object.freeze({}),
      endMagCalibration: Object.freeze({}),
    }),
    events: Object.freeze(['attitudeChange']),
    monitorData: Object.freeze([
      Object.freeze({ key: 'quat', name: '四元数', unit: '', visualization: 'attitude', chart: false }),
      Object.freeze({ key: 'accel', name: '加速度', unit: 'm/s²', chart: false }),
      Object.freeze({ key: 'gyro', name: '角速度', unit: '°/s', chart: false }),
      Object.freeze({ key: 'mag', name: '磁场', unit: 'μT', chart: false }),
      Object.freeze({ key: 'temperature', name: '温度', unit: '℃' }),
      Object.freeze({ key: 'height', name: '高度', unit: 'm' }),
      Object.freeze({ key: 'mag_accuracy', name: '磁力计精度', unit: '', chart: false }),
    ]),
  }),
  motors: Object.freeze({
    key: 'motors',
    name: '多路电机',
    direction: 'output',
    value: null,
    actions: Object.freeze(['set', 'stop']),
    actionParams: Object.freeze({
      set: Object.freeze({
        channels: Object.freeze({
          type: 'object',
          additionalProperties: Object.freeze({ type: 'number', min: 0, max: 255 }),
        }),
      }),
      stop: Object.freeze({}),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
  estim: Object.freeze({
    key: 'estim',
    name: '多路电击',
    direction: 'output',
    value: null,
    actions: Object.freeze(['set', 'stop']),
    actionParams: Object.freeze({
      set: Object.freeze({
        channel: Object.freeze({ type: 'string', enum: Object.freeze(['A', 'B', 'AB', 'a', 'b', 'ab']) }),
        intensity: Object.freeze({ type: 'number', min: 0, max: 255, default: 0 }),
        wave: Object.freeze({ type: 'string' }),
      }),
      stop: Object.freeze({}),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
  pump: Object.freeze({
    key: 'pump',
    name: '泵控制',
    direction: 'output',
    value: null,
    actions: Object.freeze(['start', 'stop']),
    actionParams: Object.freeze({
      start: Object.freeze({
        protocol: Object.freeze({ type: 'string', default: 'v1' }),
        scene: Object.freeze({ type: 'string', default: 'guan' }),
        rate: Object.freeze({ type: 'number', min: 0, max: 255 }),
        ss: Object.freeze({ type: 'number', min: 0, max: 255, default: 60 }),
      }),
      stop: Object.freeze({}),
    }),
    events: Object.freeze([]),
    monitorData: Object.freeze([]),
  }),
});

export const CAPABILITY_KEYS = Object.freeze(Object.keys(CAPABILITIES));
export const CAPABILITY_SET = new Set(CAPABILITY_KEYS);

export const DEVICE_TYPES = Object.freeze({
  PJ01: Object.freeze({
    type: 'PJ01',
    name: '往复电机控制器',
    capabilities: Object.freeze(['strength']),
    operations: Object.freeze(['start', 'stop']),
    executionStop: false,
  }),
  TD01: Object.freeze({
    type: 'TD01',
    name: '偏轴电机控制器',
    capabilities: Object.freeze(['strength']),
    operations: Object.freeze(['start', 'stop']),
    executionStop: false,
  }),
  OSR6: Object.freeze({
    type: 'OSR6',
    name: 'OSR6控制器',
    capabilities: Object.freeze(['strength']),
    operations: Object.freeze(['start', 'stop']),
    executionStop: false,
  }),
  QIYA: Object.freeze({
    type: 'QIYA',
    name: '气压传感器',
    capabilities: Object.freeze(['sphincterPressure', 'reporting']),
    operations: Object.freeze([]),
    executionStop: false,
  }),
  DIANJI: Object.freeze({
    type: 'DIANJI',
    name: '电脉冲设备',
    capabilities: Object.freeze(['shock']),
    operations: Object.freeze(['start', 'stop']),
    executionStop: false,
  }),
  ZIDONGSUO: Object.freeze({
    type: 'ZIDONGSUO',
    name: '自动锁',
    capabilities: Object.freeze(['lock', 'buttonInput']),
    operations: Object.freeze(['lock', 'unlock']),
    executionStop: false,
  }),
  QTZ: Object.freeze({
    type: 'QTZ',
    name: '测距及脚踏传感器',
    capabilities: Object.freeze(['distance', 'buttonInput', 'reporting', 'tiptoePressure']),
    operations: Object.freeze([]),
    executionStop: false,
  }),
  DZC01: Object.freeze({
    type: 'DZC01',
    name: '电子秤',
    capabilities: Object.freeze(['weight', 'reporting']),
    operations: Object.freeze([]),
    executionStop: false,
  }),
  CUNZHI01: Object.freeze({
    type: 'CUNZHI01',
    name: '寸止玩法设备',
    capabilities: Object.freeze(['sphincterPressure', 'tiptoePressure', 'strength', 'shock', 'reporting']),
    operations: Object.freeze(['start', 'stop']),
    executionStop: false,
  }),
  DAN01: Object.freeze({
    type: 'DAN01',
    name: '十轴姿态传感器',
    capabilities: Object.freeze(['attitude', 'reporting', 'buttonInput']),
    operations: Object.freeze(['magCalStart', 'magCalEnd']),
    executionStop: false,
  }),
  RT01: Object.freeze({
    type: 'RT01',
    name: '负压气动控制器',
    capabilities: Object.freeze(['sphincterPressure', 'buttonInput']),
    operations: Object.freeze([]),
    executionStop: true,
  }),
  HX01: Object.freeze({
    type: 'HX01',
    name: '呼吸监测传感器',
    capabilities: Object.freeze(['reporting', 'buttonInput']),
    operations: Object.freeze([]),
    executionStop: false,
  }),
  HRM: Object.freeze({
    type: 'HRM',
    name: '心率带',
    capabilities: Object.freeze(['heartRate']),
    operations: Object.freeze([]),
    executionStop: false,
  }),
  DGLAB: Object.freeze({
    type: 'DGLAB',
    name: '蓝牙体感设备',
    capabilities: Object.freeze(['shock', 'estim']),
    operations: Object.freeze(['start', 'stop']),
    executionStop: false,
  }),
  YCY_EMS: Object.freeze({
    type: 'YCY_EMS',
    name: '电击型设备',
    capabilities: Object.freeze(['shock', 'estim']),
    operations: Object.freeze(['start', 'stop']),
    executionStop: false,
  }),
  YCY_TOY: Object.freeze({
    type: 'YCY_TOY',
    name: '电机型设备',
    capabilities: Object.freeze(['strength', 'motors']),
    operations: Object.freeze(['start', 'stop']),
    executionStop: false,
  }),
  YCY_CUP: Object.freeze({
    type: 'YCY_CUP',
    name: '杯型设备',
    capabilities: Object.freeze(['strength', 'motors']),
    operations: Object.freeze(['start', 'stop', 'trigger']),
    executionStop: false,
  }),
  YCY_ENEMA: Object.freeze({
    type: 'YCY_ENEMA',
    name: '灌肠型设备',
    capabilities: Object.freeze(['pump']),
    operations: Object.freeze(['pumpStart', 'pumpStop', 'trigger', 'stop']),
    executionStop: false,
  }),
  SOSEXY_PID0004: Object.freeze({
    type: 'SOSEXY_PID0004',
    name: '啵啵贝',
    capabilities: Object.freeze(['strength', 'vibration', 'suction', 'shock']),
    operations: Object.freeze(['start', 'stop', 'queryStatus']),
    executionStop: false,
  }),
  GXP_XA9935: Object.freeze({
    type: 'GXP_XA9935',
    name: 'gxp艾萝机娘二代',
    capabilities: Object.freeze(['strength']),
    operations: Object.freeze(['start', 'stop', 'setMode', 'stopVibration']),
    executionStop: false,
  }),
});

export const DEVICE_TYPE_KEYS = Object.freeze(Object.keys(DEVICE_TYPES));

export const HOST_EFFECT_TYPES = Object.freeze([
  'device.set-strength',
  'device.stop-strength',
  'device.shock',
  'device.shock-stop',
  'device.lock',
  'device.set-report-delay',
  'device.stop-all',
]);

export function isValidCapability(key) {
  return typeof key === 'string' && CAPABILITY_SET.has(key);
}

export function getCapability(key) {
  return isValidCapability(key) ? CAPABILITIES[key] : null;
}

export function isValidDeviceType(type) {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(DEVICE_TYPES, type);
}

export function getDeviceType(type) {
  return isValidDeviceType(type) ? DEVICE_TYPES[type] : null;
}

export function getDeviceTypesByCapability(capabilityKey) {
  if (!isValidCapability(capabilityKey)) return [];
  return DEVICE_TYPE_KEYS.filter((type) => DEVICE_TYPES[type].capabilities.includes(capabilityKey));
}

export function hasCapabilities(type, required = []) {
  const dt = getDeviceType(type);
  if (!dt) return false;
  const list = Array.isArray(required) ? required : [required].filter(Boolean);
  return list.every((cap) => dt.capabilities.includes(cap));
}
