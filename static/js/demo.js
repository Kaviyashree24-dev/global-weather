/* Explicitly labelled Demo Mode scenarios (Rain, Storm, Heat).
   Used ONLY when the user clicks a Demo Mode button or opens /?demo=rain|storm|heat.
   Never mixed with real Open-Meteo data, saved places, history, alerts, or model training.
   current.rain_chance matches max rain_chance over the first 3 hourly entries. */

(function () {
  function buildHourly(baseTemp, rainChance, rainMm, hum, wind, code, icon, cond) {
    const now = new Date();
    const rows = [];
    for (let i = 0; i < 24; i += 1) {
      const dt = new Date(now.getTime() + i * 3600000);
      const hh = String(dt.getHours()).padStart(2, "0");
      const wave = i === 0 ? 0 : Math.round(Math.sin((i / 24) * Math.PI * 2 - 1) * 2);
      const hVal = Math.min(98, Math.max(15, hum + (i % 3) - 1));
      rows.push({
        time: `${dt.toISOString().slice(0, 13)}:00`,
        label: `${hh}:00`,
        temp: baseTemp + wave,
        rain_chance: Math.min(100, Math.max(0, rainChance - (i > 12 ? 15 : 0))),
        rain_mm: i < 8 ? rainMm : Math.max(0, rainMm * 0.4),
        humidity: hVal,
        humidity_label: hVal >= 70 ? "humid" : hVal <= 35 ? "dry" : "comfortable",
        wind: wind + (i % 4),
        uv_index: Math.max(0, Math.round(Math.sin(Math.max(0, Math.min(Math.PI, ((dt.getHours() - 6) / 12) * Math.PI))) * 70) / 10),
        pressure: 1006 + (i % 3) - 1,
        weather_code: code,
        is_day: dt.getHours() >= 6 && dt.getHours() < 18 ? 1 : 0,
        icon,
        condition: cond,
      });
    }
    return rows;
  }

  function buildDaily(minT, maxT, rainChance, rainMm, wind, icon, cond) {
    const days = ["Today", "Wed", "Thu", "Fri", "Sat", "Sun", "Mon"];
    const now = new Date();
    return days.map((day, idx) => {
      const dt = new Date(now.getTime() + idx * 86400000);
      const shortDate = dt.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      return {
        date: dt.toISOString().slice(0, 10),
        day,
        short_date: shortDate,
        temp_min: minT + (idx % 2),
        temp_max: maxT - (idx % 3),
        rain_chance: idx === 0 ? rainChance : Math.max(10, rainChance - idx * 8),
        rain_sum: idx === 0 ? rainMm : Math.max(0, Math.round((rainMm * (0.6 - idx * 0.08)) * 10) / 10),
        wind_max: wind,
        icon,
        condition: cond,
      };
    });
  }

  function getScenario(key) {
    if (key === "rain") {
      return {
        place: {
          name: "[DEMO] Heavy Rain Scenario",
          region: "Sample data only",
          country: "Not a real location",
          latitude: 0,
          longitude: 0,
        },
        data: {
          latitude: 0,
          longitude: 0,
          timezone_abbreviation: "DEMO",
          current: {
            time: new Date().toISOString().slice(0, 16),
            temp: 22,
            feels_like: 23,
            humidity: 91,
            humidity_label: "humid",
            wind: 22,
            rain_chance: 92,
            uv_index: 1,
            dew_point: 20.4,
            pressure: 1004.2,
            weather_code: 65,
            is_day: 1,
            icon: "rain",
            condition: "Heavy rain",
          },
          hourly: buildHourly(22, 92, 8.5, 90, 20, 65, "rain", "Heavy rain"),
          daily: buildDaily(20, 25, 92, 72.4, 28, "rain", "Heavy rain"),
          air_quality: { us_aqi: 24, category: "Good", pm2_5: 6.1, pm10: 12.0 },
          suggestions: [
            { icon: "umbrella", tone: "warn", text: "Carry an umbrella. High chance of rain today." },
          ],
          alerts: [
            {
              type: "heavy_rain",
              title: "Heavy rain warning",
              date_label: "Today",
              value: "72.4 mm",
              value_num: 72.4,
              unit: "mm",
            },
          ],
          best_times: {
            travel: { suitable: false },
            walking: { suitable: false },
            drying_clothes: { suitable: false },
          },
        },
      };
    }

    if (key === "storm") {
      return {
        place: {
          name: "[DEMO] Thunderstorm Scenario",
          region: "Sample data only",
          country: "Not a real location",
          latitude: 0,
          longitude: 0,
        },
        data: {
          latitude: 0,
          longitude: 0,
          timezone_abbreviation: "DEMO",
          current: {
            time: new Date().toISOString().slice(0, 16),
            temp: 24,
            feels_like: 26,
            humidity: 88,
            humidity_label: "humid",
            wind: 46,
            rain_chance: 95,
            uv_index: 0,
            dew_point: 21.8,
            pressure: 996.5,
            weather_code: 95,
            is_day: 0,
            icon: "storm",
            condition: "Thunderstorm",
          },
          hourly: buildHourly(24, 95, 11.2, 88, 44, 95, "storm", "Thunderstorm"),
          daily: buildDaily(21, 27, 95, 68.0, 48, "storm", "Thunderstorm"),
          air_quality: { us_aqi: 30, category: "Good", pm2_5: 7.4, pm10: 15.2 },
          suggestions: [
            { icon: "umbrella", tone: "warn", text: "Carry an umbrella. High chance of rain today." },
            { icon: "wind", tone: "warn", text: "Strong gusts expected. Take care when riding or driving." },
          ],
          alerts: [
            {
              type: "strong_wind",
              title: "Strong wind warning",
              date_label: "Today",
              value: "48 km/h",
              value_num: 48,
              unit: "km/h",
            },
          ],
          best_times: {
            travel: { suitable: false },
            walking: { suitable: false },
            drying_clothes: { suitable: false },
          },
        },
      };
    }

    if (key === "heat") {
      return {
        place: {
          name: "[DEMO] Extreme Heat Scenario",
          region: "Sample data only",
          country: "Not a real location",
          latitude: 0,
          longitude: 0,
        },
        data: {
          latitude: 0,
          longitude: 0,
          timezone_abbreviation: "DEMO",
          current: {
            time: new Date().toISOString().slice(0, 16),
            temp: 42,
            feels_like: 45,
            humidity: 28,
            humidity_label: "dry",
            wind: 14,
            rain_chance: 0,
            uv_index: 10,
            dew_point: 19.6,
            pressure: 1009.4,
            weather_code: 0,
            is_day: 1,
            icon: "sun",
            condition: "Clear sky",
          },
          hourly: buildHourly(40, 0, 0, 28, 12, 0, "sun", "Clear sky"),
          daily: buildDaily(29, 43, 0, 0, 18, "sun", "Clear sky"),
          air_quality: { us_aqi: 82, category: "Moderate", pm2_5: 26.8, pm10: 54.3 },
          suggestions: [
            { icon: "thermometer", tone: "warn", text: "Very warm afternoon ahead. Drink water and prefer shaded routes." },
          ],
          alerts: [
            {
              type: "heat",
              title: "Heat warning",
              date_label: "Today",
              value: "43°C",
              value_num: 43,
              unit: "C",
            },
          ],
          best_times: {
            travel: { suitable: false },
            walking: { suitable: false },
            drying_clothes: {
              suitable: true,
              start_label: "08:00",
              end_label: "10:00",
              day_label: "Today",
              max_rain_chance: 0,
              avg_temp: 34,
              max_wind: 12,
              avg_humidity: 30,
              humidity_label: "dry",
            },
          },
        },
      };
    }

    return null;
  }

  window.DemoScenarios = { getScenario };
})();
