/** 天气探针的纯逻辑：WMO 天气码、效果分类、风速文字与 Open-Meteo 响应解析。 */

export type WeatherEffect = 'rain' | 'snow' | 'storm' | 'wind' | 'fog' | 'cloudy' | 'clear' | 'idle';

export interface WeatherSnapshot {
  temperature: number;
  apparent: number;
  humidity: number;
  windSpeed: number;
  code: number;
  isDay: boolean;
  time: string;
  timezone: string;
}

export const WIND_EFFECT_MIN = 24;

const LABELS: Record<number, string> = {
  0: '晴朗',
  1: '晴间少云',
  2: '多云',
  3: '阴',
  45: '雾',
  48: '雾凇',
  51: '小毛毛雨',
  53: '毛毛雨',
  55: '大毛毛雨',
  56: '冻毛毛雨',
  57: '强冻毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨',
  67: '强冻雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '雪粒',
  80: '小阵雨',
  81: '阵雨',
  82: '强阵雨',
  85: '阵雪',
  86: '强阵雪',
  95: '雷暴',
  96: '雷暴伴冰雹',
  99: '强雷暴伴冰雹',
};

const SNOW = new Set([71, 73, 75, 77, 85, 86]);
const RAIN = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82]);
const STORM = new Set([95, 96, 99]);
const FOG = new Set([45, 48]);
const CLOUD = new Set([1, 2, 3]);

export function weatherLabel(code: number): string {
  return LABELS[code] ?? '天气变化';
}

/**
 * 决定 Canvas 主效果。降水/雷暴优先；无降水时大风优先于多云；
 * rain/snow 场景下风速仍会传给动画层做斜吹，不会丢掉大风的信息。
 */
export function weatherEffect(code: number, windSpeed = 0): WeatherEffect {
  if (!Number.isFinite(code)) return 'idle';
  if (STORM.has(code)) return 'storm';
  if (SNOW.has(code)) return 'snow';
  if (RAIN.has(code)) return 'rain';
  if (FOG.has(code)) return 'fog';
  if (Number.isFinite(windSpeed) && windSpeed >= WIND_EFFECT_MIN) return 'wind';
  if (CLOUD.has(code)) return 'cloudy';
  return 'clear';
}

export function windLabel(speed: number): string {
  if (!Number.isFinite(speed)) return '';
  if (speed < 1) return '静风';
  if (speed < 6) return '轻风';
  if (speed < 12) return '微风';
  if (speed < 20) return '和风';
  if (speed < 29) return '清劲风';
  if (speed < 39) return '强风';
  if (speed < 50) return '大风';
  if (speed < 62) return '烈风';
  return '暴风';
}

export const effectLabel = (effect: WeatherEffect): string =>
  ({
    clear: 'CLEAR',
    cloudy: 'CLOUD',
    fog: 'FOG',
    wind: 'WIND',
    rain: 'RAIN',
    snow: 'SNOW',
    storm: 'STORM',
    idle: 'WX',
  })[effect];

/** 解析 Open-Meteo current 响应；字段缺失/非数字时返回 null，界面负责降级。 */
export function parseWeatherResponse(raw: unknown): WeatherSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const root = raw as { current?: unknown; timezone?: unknown };
  if (!root.current || typeof root.current !== 'object') return null;
  const current = root.current as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  const temperature = num(current.temperature_2m);
  const apparent = num(current.apparent_temperature);
  const humidity = num(current.relative_humidity_2m);
  const windSpeed = num(current.wind_speed_10m);
  const code = num(current.weather_code);
  if (temperature === null || apparent === null || humidity === null || windSpeed === null || code === null) {
    return null;
  }

  return {
    temperature,
    apparent,
    humidity,
    windSpeed,
    code: Math.round(code),
    isDay: current.is_day === 1 || current.is_day === true,
    time: typeof current.time === 'string' ? current.time : '',
    timezone: typeof root.timezone === 'string' ? root.timezone : '',
  };
}
