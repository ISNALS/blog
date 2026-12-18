/**
 * 天气探针：IP 定位 → Open-Meteo 当前实况 → Canvas 动态天气。
 *
 * 数据流全部在浏览器里：
 *   detectIpLocation()（与网络探针共享一次请求）
 *     → fetch(`https://api.open-meteo.com/v1/forecast?current=...`)
 *     → WMO 天气码 + 风速 → WeatherEffect → Canvas 粒子。
 *
 * 画布只负责「氛围」：雨/雪/雷暴/风线/雾云/晴空微粒。信息文字始终在 DOM 里，
 * Canvas 失败、定位失败或接口失败时只收起效果并显示一句说明，不留空白框。
 * prefers-reduced-motion 下不启动 rAF，只画一帧静态粒子。
 */
import { detectIpLocation, type IpLocation } from './ip-location';
import {
  WIND_EFFECT_MIN,
  effectLabel,
  parseWeatherResponse,
  weatherEffect,
  weatherLabel,
  windLabel,
  type WeatherEffect,
  type WeatherSnapshot,
} from '../lib/weather';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const CURRENT_FIELDS = 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  len: number;
  phase: number;
  sway: number;
  twinkle: number;
  alpha: number;
}

type Ctx = CanvasRenderingContext2D;

const rand = (min: number, max: number) => min + Math.random() * (max - min);

function countryName(cc: string): string {
  if (!/^[A-Z]{2}$/.test(cc)) return '';
  try {
    return new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(cc) ?? cc;
  } catch {
    return cc;
  }
}

function placeLabel(loc: IpLocation): string {
  const country = countryName(loc.countryCode);
  const place = loc.city || loc.region;
  return [place, country && country !== place ? country : ''].filter(Boolean).join(' · ') || 'IP 定位';
}

async function fetchWeather(lat: number, lon: number): Promise<WeatherSnapshot> {
  const url = new URL(FORECAST_URL);
  url.search = new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lon.toFixed(3),
    current: CURRENT_FIELDS,
    timezone: 'auto',
    wind_speed_unit: 'kmh',
  }).toString();
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const snapshot = parseWeatherResponse(await res.json());
  if (!snapshot) throw new Error('Open-Meteo 响应字段不完整');
  return snapshot;
}

class WeatherCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: Ctx;
  private w = 0;
  private h = 0;
  private effect: WeatherEffect = 'idle';
  private wind = 0;
  private isDay = true;
  private particles: Particle[] = [];
  private raf = 0;
  private last = 0;
  private time = 0;
  private visible = true;
  private reduced = false;
  private lightning = 0;
  private bolt: Array<[number, number]> = [];
  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 不可用');
    this.canvas = canvas;
    this.ctx = ctx;
    this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        this.visible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.05 },
    );
    this.intersectionObserver.observe(canvas);
    this.resize();
  }

  setWeather(effect: WeatherEffect, windSpeed: number, isDay: boolean) {
    this.effect = effect;
    this.wind = Number.isFinite(windSpeed) ? windSpeed : 0;
    this.isDay = isDay;
    this.lightning = 0;
    this.bolt = [];
    this.spawn();
    if (this.reduced) {
      this.draw(0);
      return;
    }
    this.start();
  }

  destroy() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    this.resizeObserver = null;
    this.intersectionObserver = null;
  }

  private start() {
    if (this.raf || this.reduced) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (ts: number) => {
    if (!this.canvas.isConnected) {
      this.destroy();
      return;
    }
    const dt = this.last ? Math.min(0.05, (ts - this.last) / 1000) : 0.016;
    this.last = ts;
    if (this.visible && !document.hidden) this.draw(dt);
    this.raf = requestAnimationFrame(this.frame);
  };

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === this.w && h === this.h && this.ctx.getTransform().a === dpr) return;
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.spawn();
    if (this.reduced) this.draw(0);
  }

  private spawn() {
    const area = Math.max(1, this.w * this.h);
    const density = Math.min(2.2, Math.max(0.6, area / (1000 * 210)));
    const make = (count: number, create: (i: number) => Particle): Particle[] =>
      Array.from({ length: Math.round(count * density) }, (_, i) => create(i));

    if (this.effect === 'rain' || this.effect === 'storm') {
      const count = this.effect === 'storm' ? 110 : 80;
      this.particles = make(count, () => {
        const vy = rand(520, 900);
        return {
          x: rand(-40, this.w + 40),
          y: rand(-this.h, this.h),
          vx: this.wind * 10,
          vy,
          size: rand(0.8, 1.7),
          len: rand(9, 18),
          phase: 0,
          sway: 0,
          twinkle: 0,
          alpha: rand(0.14, 0.34),
        };
      });
    } else if (this.effect === 'snow') {
      this.particles = make(72, () => ({
        x: rand(-20, this.w + 20),
        y: rand(-this.h, this.h),
        vx: this.wind * 5.5,
        vy: rand(16, 46),
        size: rand(1.4, 3.4),
        len: 0,
        phase: rand(0, Math.PI * 2),
        sway: rand(8, 22),
        twinkle: rand(0.7, 2.1),
        alpha: rand(0.35, 0.78),
      }));
    } else if (this.effect === 'wind') {
      this.particles = make(18, (i) => ({
        x: rand(0, this.w + 200),
        y: rand(0, this.h),
        vx: rand(160, 280) + this.wind * 4,
        vy: 0,
        size: 1,
        len: 34 + (i % 5) * 16,
        phase: rand(0, Math.PI * 2),
        sway: 0,
        twinkle: 0,
        alpha: 0,
      }));
    } else if (this.effect === 'clear') {
      this.particles = make(34, () => ({
        x: rand(0, this.w),
        y: rand(0, this.h),
        vx: rand(-5, 12),
        vy: this.isDay ? rand(-8, -2) : rand(-1.5, 1.5),
        size: this.isDay ? rand(1.2, 2.6) : rand(1, 2),
        len: 0,
        phase: rand(0, Math.PI * 2),
        sway: rand(0.4, 1.4),
        twinkle: rand(0.6, 1.8),
        alpha: this.isDay ? rand(0.1, 0.24) : rand(0.25, 0.7),
      }));
    } else {
      this.particles = [];
    }
  }

  private draw(dt: number) {
    const { ctx } = this;
    if (!this.w || !this.h) return;
    ctx.clearRect(0, 0, this.w, this.h);
    this.time += dt;

    switch (this.effect) {
      case 'rain':
        this.drawRain(dt, false);
        break;
      case 'storm':
        this.drawRain(dt, true);
        break;
      case 'snow':
        this.drawSnow(dt);
        break;
      case 'wind':
        this.drawWind(dt);
        break;
      case 'fog':
        this.drawFog(dt);
        break;
      case 'cloudy':
        this.drawCloudy(dt);
        break;
      case 'clear':
        this.drawClear(dt);
        break;
      default:
        break;
    }
  }

  private isLightTheme() {
    return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  }

  private drawRain(dt: number, storm: boolean) {
    const { ctx, w, h } = this;
    const light = this.isLightTheme();
    if (this.wind >= WIND_EFFECT_MIN) this.drawWindLines(0.55);

    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.y > h + 24) {
        p.y = -24;
        p.x = rand(-40, w + 40);
      }
      if (p.x > w + 36) p.x = -36;
      if (p.x < -36) p.x = w + 36;

      const nx = p.vx / p.vy;
      ctx.strokeStyle = light ? `rgba(45, 60, 80, ${p.alpha})` : `rgba(176, 202, 232, ${p.alpha})`;
      ctx.lineWidth = p.size;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - nx * p.len, p.y - p.len);
      ctx.stroke();
    }

    if (!storm) return;
    this.lightning = Math.max(0, this.lightning - dt * 2.4);
    if (Math.random() < dt * 0.12) {
      this.lightning = 1;
      let x = w * rand(0.15, 0.85);
      let y = 0;
      this.bolt = [[x, y]];
      for (let i = 0; i < 7; i += 1) {
        x += rand(-26, 26);
        y += h / 7;
        this.bolt.push([x, y]);
      }
    }
    if (this.lightning > 0) {
      ctx.fillStyle = light
        ? `rgba(70, 90, 120, ${this.lightning * 0.08})`
        : `rgba(225, 235, 255, ${this.lightning * 0.1})`;
      ctx.fillRect(0, 0, w, h);
      if (this.bolt.length > 1) {
        ctx.strokeStyle = light
          ? `rgba(45, 65, 95, ${Math.min(0.55, this.lightning * 0.7)})`
          : `rgba(240, 246, 255, ${Math.min(0.55, this.lightning * 0.7)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        this.bolt.forEach(([x1, y1], i) => (i === 0 ? ctx.moveTo(x1, y1) : ctx.lineTo(x1, y1)));
        ctx.stroke();
      }
    }
  }

  private drawSnow(dt: number) {
    const { ctx, w, h } = this;
    const light = this.isLightTheme();
    if (this.wind >= WIND_EFFECT_MIN) this.drawWindLines(0.4);
    for (const p of this.particles) {
      p.phase += p.twinkle * dt;
      p.x += (p.vx + Math.sin(p.phase) * p.sway) * dt;
      p.y += p.vy * dt;
      if (p.y > h + 12) {
        p.y = -12;
        p.x = rand(-20, w + 20);
      }
      if (p.x > w + 20) p.x = -20;
      if (p.x < -20) p.x = w + 20;
      const alpha = p.alpha * (0.76 + 0.24 * Math.sin(p.phase));
      ctx.fillStyle = light ? `rgba(45, 55, 70, ${alpha})` : `rgba(238, 244, 255, ${alpha})`;
      ctx.fillRect(p.x, p.y, p.size, p.size);
    }
  }

  private drawWind(_dt: number) {
    const { ctx, w, h } = this;
    const t = this.time;
    const light = this.isLightTheme();
    this.drawWindLines(1);
    // 几片低饱和度的“落叶/尘粒”跟着风走，给风线一个方向参照。
    for (let i = 0; i < 12; i += 1) {
      const speed = 150 + this.wind * 3 + (i % 3) * 36;
      const x = ((t * speed + i * 173) % (w + 40)) - 20;
      const y = h * (0.14 + ((i * 47) % 70) / 100) + Math.sin(t * 1.8 + i) * 8;
      ctx.fillStyle = light
        ? `rgba(165, 78, 42, ${0.18 + (i % 4) * 0.04})`
        : `rgba(217, 111, 74, ${0.1 + (i % 4) * 0.035})`;
      ctx.fillRect(x, y, 3, 2);
    }
  }

  private drawWindLines(strength: number) {
    const { ctx, w, h } = this;
    const t = this.time;
    const light = this.isLightTheme();
    const count = 20;
    for (let i = 0; i < count; i += 1) {
      const speed = 170 + this.wind * 4 + (i % 4) * 55;
      const x = ((t * speed + i * 137) % (w + 260)) - 130;
      const y = h * (0.08 + ((i * 53) % 80) / 100);
      const len = 28 + (i % 5) * 18;
      const alpha = (0.06 + (i % 3) * 0.035) * strength;
      ctx.strokeStyle = light
        ? `rgba(45, 55, 70, ${Math.min(0.35, alpha * 1.5)})`
        : `rgba(205, 220, 235, ${alpha})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(x + len * 0.33, y - 4, x + len * 0.66, y + 4, x + len, y);
      ctx.stroke();
    }
  }

  private drawCloudy(_dt: number) {
    const { ctx, w, h } = this;
    const t = this.time;
    const light = this.isLightTheme();
    for (let i = 0; i < 7; i += 1) {
      const speed = 12 + (i % 3) * 7;
      const x = (((i + 0.5) / 7) * w + t * speed * (i % 2 ? 1 : -1) + w * 2) % (w + 220) - 110;
      const y = h * (0.2 + 0.5 * (((i * 37) % 100) / 100));
      const r = 64 + (i % 3) * 34;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, light ? 'rgba(60, 72, 90, 0.14)' : 'rgba(170, 182, 198, 0.11)');
      g.addColorStop(0.55, light ? 'rgba(60, 72, 90, 0.07)' : 'rgba(170, 182, 198, 0.055)');
      g.addColorStop(1, light ? 'rgba(60, 72, 90, 0)' : 'rgba(170, 182, 198, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }

  private drawFog(_dt: number) {
    const { ctx, w, h } = this;
    const t = this.time;
    const light = this.isLightTheme();
    for (let i = 0; i < 6; i += 1) {
      const y = h * (0.15 + i * 0.12);
      const bandW = 220 + (i % 3) * 70;
      const x = ((t * (8 + i * 2) + i * 97 + w * 2) % (w + bandW)) - bandW;
      const g = ctx.createLinearGradient(x, 0, x + bandW, 0);
      g.addColorStop(0, light ? 'rgba(60, 72, 90, 0)' : 'rgba(210, 220, 230, 0)');
      g.addColorStop(
        0.5,
        light ? `rgba(60, 72, 90, ${0.06 + (i % 2) * 0.03})` : `rgba(210, 220, 230, ${0.05 + (i % 2) * 0.025})`,
      );
      g.addColorStop(1, light ? 'rgba(60, 72, 90, 0)' : 'rgba(210, 220, 230, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x, y, bandW, 26);
    }
  }

  private drawClear(dt: number) {
    const { ctx, w, h } = this;
    const light = this.isLightTheme();
    if (this.isDay) {
      const sx = w * 0.84;
      const sy = h * 0.16;
      const r = Math.min(w, h) * 0.8;
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
      g.addColorStop(0, light ? 'rgba(230, 140, 70, 0.2)' : 'rgba(255, 188, 120, 0.18)');
      g.addColorStop(0.35, light ? 'rgba(230, 140, 70, 0.07)' : 'rgba(255, 188, 120, 0.06)');
      g.addColorStop(1, light ? 'rgba(230, 140, 70, 0)' : 'rgba(255, 188, 120, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.phase += p.twinkle * dt;
      if (p.x > w + 8) p.x = -8;
      if (p.x < -8) p.x = w + 8;
      if (p.y > h + 8) p.y = -8;
      if (p.y < -8) p.y = h + 8;
      const twinkle = 0.72 + 0.28 * Math.sin(p.phase);
      ctx.fillStyle = light
        ? this.isDay
          ? `rgba(150, 85, 35, ${p.alpha * twinkle})`
          : `rgba(55, 70, 105, ${p.alpha * twinkle})`
        : this.isDay
          ? `rgba(255, 215, 170, ${p.alpha * twinkle})`
          : `rgba(215, 225, 255, ${p.alpha * twinkle})`;
      if (this.isDay) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(p.x, p.y, p.size, p.size);
      }
    }
  }
}

function timeLabel(time: string): string {
  const m = /T(\d{2}:\d{2})/.exec(time);
  return m ? m[1] : '';
}

/** 不支持的 CSS/Canvas 或浏览器禁用 Canvas 时，文字信息仍然渲染。 */
function safeWeatherCanvas(canvas: HTMLCanvasElement | null): WeatherCanvas | null {
  if (!canvas) return null;
  try {
    return new WeatherCanvas(canvas);
  } catch {
    return null;
  }
}

export function initWeather(root: ParentNode = document) {
  const el = root.querySelector<HTMLElement>('[data-weather-probe]');
  if (!el || el.dataset.weatherDone === '1') return;
  el.dataset.weatherDone = '1';

  const stage = el.querySelector<HTMLElement>('[data-weather-stage]');
  const canvas = el.querySelector<HTMLCanvasElement>('[data-weather-canvas]');
  const locEl = el.querySelector<HTMLElement>('[data-weather-loc]');
  const tempEl = el.querySelector<HTMLElement>('[data-weather-temp]');
  const descEl = el.querySelector<HTMLElement>('[data-weather-desc]');
  const subEl = el.querySelector<HTMLElement>('[data-weather-sub]');
  const windEl = el.querySelector<HTMLElement>('[data-weather-wind]');
  const humidityEl = el.querySelector<HTMLElement>('[data-weather-humidity]');
  const feelsEl = el.querySelector<HTMLElement>('[data-weather-feels]');
  const updatedEl = el.querySelector<HTMLElement>('[data-weather-updated]');
  const stateEl = el.querySelector<HTMLElement>('[data-weather-state]');
  const glyphEl = el.querySelector<HTMLElement>('[data-weather-glyph]');

  const effectCanvas = safeWeatherCanvas(canvas);
  document.addEventListener('astro:before-swap', () => effectCanvas?.destroy(), { once: true });

  const say = (text: string) => {
    if (stateEl) stateEl.textContent = text;
  };
  const setDesc = (text: string) => {
    if (descEl) descEl.textContent = text;
  };

  const paint = (loc: IpLocation, snap: WeatherSnapshot) => {
    const effect = weatherEffect(snap.code, snap.windSpeed);
    if (locEl) locEl.textContent = placeLabel(loc);
    if (tempEl) tempEl.textContent = String(Math.round(snap.temperature));
    if (descEl) {
      descEl.textContent = `${weatherLabel(snap.code)}${
        snap.windSpeed >= WIND_EFFECT_MIN ? ` · ${windLabel(snap.windSpeed)}` : ''
      }`;
    }
    if (subEl) {
      subEl.textContent = `${windLabel(snap.windSpeed)} ${Math.round(snap.windSpeed)} km/h`;
    }
    if (windEl) windEl.textContent = `${Math.round(snap.windSpeed)} km/h`;
    if (humidityEl) humidityEl.textContent = `${Math.round(snap.humidity)}%`;
    if (feelsEl) feelsEl.textContent = `${Math.round(snap.apparent)}°`;
    if (updatedEl) updatedEl.textContent = timeLabel(snap.time) || '刚刚';
    if (glyphEl) glyphEl.textContent = effectLabel(effect);
    if (stage) {
      stage.dataset.weatherKind = effect;
      stage.dataset.windLevel = snap.windSpeed >= WIND_EFFECT_MIN ? 'strong' : 'normal';
    }
    say('');
    effectCanvas?.setWeather(effect, snap.windSpeed, snap.isDay);
  };

  void (async () => {
    setDesc('正在根据 IP 定位…');
    const loc = await detectIpLocation();
    if (!el.isConnected) return;
    if (!loc) {
      if (locEl) locEl.textContent = 'IP 定位不可用';
      setDesc('天气暂时不可用');
      say('IP 定位服务暂时联系不上，天气效果已收起');
      return;
    }
    if (locEl) locEl.textContent = placeLabel(loc);
    setDesc('正在获取当地当前天气…');
    try {
      const snapshot = await fetchWeather(loc.latitude, loc.longitude);
      if (!el.isConnected) return;
      paint(loc, snapshot);
    } catch {
      if (!el.isConnected) return;
      setDesc('天气暂时不可用');
      say('天气接口暂时联系不上，请稍后再试');
    }
  })();
}
