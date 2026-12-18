/** 天气探针纯逻辑单测：WMO 码、效果分类、风速文字、Open-Meteo 解析。 */
import assert from 'node:assert/strict';
import { effectLabel, parseWeatherResponse, weatherEffect, weatherLabel, windLabel } from '../src/lib/weather.ts';

let pass = 0;
let failed = 0;
const ok = (name: string, fn: () => void) => {
  try {
    fn();
    pass += 1;
    console.log(`  OK   ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
};

ok('WMO 天气码转中文描述', () => {
  assert.equal(weatherLabel(0), '晴朗');
  assert.equal(weatherLabel(61), '小雨');
  assert.equal(weatherLabel(73), '中雪');
  assert.equal(weatherLabel(95), '雷暴');
  assert.equal(weatherLabel(999), '天气变化');
});

ok('雨/雪/雷暴/雾/多云/晴效果分类', () => {
  assert.equal(weatherEffect(61, 5), 'rain');
  assert.equal(weatherEffect(71, 5), 'snow');
  assert.equal(weatherEffect(73, 40), 'snow');
  assert.equal(weatherEffect(95, 10), 'storm');
  assert.equal(weatherEffect(45, 10), 'fog');
  assert.equal(weatherEffect(2, 10), 'cloudy');
  assert.equal(weatherEffect(0, 10), 'clear');
  assert.equal(weatherEffect(2, 30), 'wind');
  assert.equal(weatherEffect(0, 24), 'wind');
  assert.equal(weatherEffect(0, 23.9), 'clear');
  assert.equal(weatherEffect(NaN, 30), 'idle');
});

ok('风速等级与效果英文标签', () => {
  assert.equal(windLabel(0), '静风');
  assert.equal(windLabel(4), '轻风');
  assert.equal(windLabel(15), '和风');
  assert.equal(windLabel(30), '强风');
  assert.equal(windLabel(45), '大风');
  assert.equal(effectLabel('snow'), 'SNOW');
  assert.equal(effectLabel('wind'), 'WIND');
  assert.equal(effectLabel('idle'), 'WX');
});

ok('解析 Open-Meteo 当前天气响应', () => {
  const snapshot = parseWeatherResponse({
    timezone: 'Asia/Shanghai',
    current: {
      time: '2026-12-18T18:15',
      temperature_2m: 3.4,
      apparent_temperature: 0.2,
      relative_humidity_2m: 72,
      weather_code: 71,
      is_day: 0,
      wind_speed_10m: 18.5,
    },
  });
  assert.deepEqual(snapshot, {
    temperature: 3.4,
    apparent: 0.2,
    humidity: 72,
    windSpeed: 18.5,
    code: 71,
    isDay: false,
    time: '2026-12-18T18:15',
    timezone: 'Asia/Shanghai',
  });
});

ok('缺失/损坏的天气响应返回 null，不抛异常', () => {
  assert.equal(parseWeatherResponse(null), null);
  assert.equal(parseWeatherResponse({}), null);
  assert.equal(parseWeatherResponse({ current: { temperature_2m: 1 } }), null);
  assert.equal(
    parseWeatherResponse({
      current: {
        temperature_2m: 1,
        apparent_temperature: 1,
        relative_humidity_2m: 50,
        wind_speed_10m: 2,
        weather_code: '61',
      },
    }),
    null,
  );
});

console.log(`\n通过 ${pass} 项，失败 ${failed} 项`);
if (failed) process.exit(1);
console.log('天气效果映射与解析符合预期');
