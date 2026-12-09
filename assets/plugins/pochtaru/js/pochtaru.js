class PochtaPvzMap {
    /**
     * @param {string} containerId - ID HTML-элемента для карты
     * @param {string} center - Координаты центра карты
     * @param {Function} [onError] - Колбэк для вывода ошибок (по умолчанию alert)
     */
    constructor(containerId, center, onError) {
        this.containerId = containerId;
        this.center = center || [55.76, 37.64];
        this.onError = onError || ((msg) => alert(msg));

        this.map = null;
        this.searchControl = null;
        this.clusterer = null;
        this.pageSize = 200;
        this.prevBounds = null; // { current, prev }
        this.isFetching = false;
        this.pendingBounds = null;
        this.activeAbortController = null;
        this.fetchTimeout = 5000; // таймаут одного запроса (мс)
        this.boundsChangeThreshold = 0.01; // градусов (~1 км)

        // Кэш всех загруженных точек: ключ → { id, coords }
        this.allPointsMap = new Map();
        this.pointDetailsCache = new Map();
        this.sidebar = null;
        this.activePointId = null;

        this.init();
    }

    init() {
        ymaps.ready(() => {
            this.map = new ymaps.Map(this.containerId, {
                center: this.center,
                zoom: 10,
                controls: ['zoomControl', 'typeSelector']
            });
            this.searchControl = new ymaps.control.SearchControl({
                options: {
                    noPlacemark: true,
                    noCentering: false,
                    noPopup: true,
                    provider: 'yandex#map',
                    placeholderContent: 'Введите адрес для поиска'
                }
            });
            this.searchControl.events.add('load', (e) => {
                const results = this.searchControl.getResultsArray();
                if (results.length) {
                    const coords = results[0].geometry.getCoordinates();
                    this.map.setCenter(coords, this.map.getZoom(), {duration: 300});
                }
            });
            this.map.controls.add(this.searchControl);

            // Один экземпляр кластеризатора на всё время
            this.clusterer = new ymaps.Clusterer({
                preset: 'islands#invertedVioletClusterIcons',
                clusterDisableClickZoom: false,
                clusterBalloonContentLayout: 'cluster#balloonCarousel',
            });
            this.map.geoObjects.add(this.clusterer);

            const mapContainer = document.getElementById(this.containerId);
            if (mapContainer) {
                // Убедимся, что контейнер имеет position: relative
                if (window.getComputedStyle(mapContainer).position === 'static') {
                    mapContainer.style.position = 'relative';
                }
                this.sidebar = document.createElement('div');
                this.sidebar.className = 'pochta-sidebar';
                this.sidebar.innerHTML = '<span class="pochta-sidebar-close" style="position:absolute; top:5px; right:10px; cursor:pointer; font-size:20px;">&times;</span>';
                this.sidebar.style.cssText = `
            display: none;
            position: absolute;
            top: 10px;
            right: 10px;
            width: 320px;
            max-height: 80%;
            overflow-y: auto;
            background: white;
            padding: 15px;
            box-shadow: 0 0 10px rgba(0,0,0,0.3);
            z-index: 1000;
            border-radius: 4px;
          `;
                mapContainer.appendChild(this.sidebar);
                // Обработчик закрытия
                this.sidebar.querySelector('.pochta-sidebar-close').addEventListener('click', () => {
                    this.sidebar.style.display = 'none';
                });
            }

            this.map.events.add('boundschange', this.onBoundsChange.bind(this));

            // Немедленная загрузка для стартовой области
            setTimeout(() => {
                const bounds = this.getRequestBounds();
                if (bounds) {
                    this.pendingBounds = bounds;
                    this.loadPendingBounds();
                }
            }, 300);
        });

    }

    /** Возвращает координаты текущего видимого прямоугольника */
    getRequestBounds() {
        const bounds = this.map.getBounds();
        if (!bounds) return null;
        const [sw, ne] = bounds;
        return {
            currentTopRightPoint: [ne[1], ne[0]],
            currentBottomLeftPoint: [sw[1], sw[0]],
        };
    }

    /** Обработчик изменения границ карты (с фильтрацией мелких сдвигов) */
    onBoundsChange() {
        const current = this.getRequestBounds();
        if (!current) return;

        // Фильтруем микро-изменения
        if (this.prevBounds) {
            const prev = this.prevBounds.current;
            const dLng = Math.abs(current.currentTopRightPoint[0] - prev.currentTopRightPoint[0]);
            const dLat = Math.abs(current.currentTopRightPoint[1] - prev.currentTopRightPoint[1]);
            if (dLng < this.boundsChangeThreshold && dLat < this.boundsChangeThreshold) {
                return;
            }
        }

        this.pendingBounds = current;

        // Отменяем текущую загрузку, если она идёт
        if (this.activeAbortController) {
            this.activeAbortController.abort();
            this.activeAbortController = null;
        }
        if (!this.isFetching) {
            this.loadPendingBounds();
        }
    }

    /** Запускает загрузку для ожидающих границ, если они есть */
    async loadPendingBounds() {
        if (!this.pendingBounds || this.isFetching) return;
        this.isFetching = true;
        const boundsToLoad = this.pendingBounds;
        this.pendingBounds = null;

        this.activeAbortController = new AbortController();
        const signal = this.activeAbortController.signal;

        try {
            await this.fetchPointsForBounds(boundsToLoad, signal);
        } finally {
            this.isFetching = false;
            this.activeAbortController = null;
            // Если за время загрузки появились новые границы — запускаем их
            if (this.pendingBounds) {
                this.loadPendingBounds();
            }
        }
    }

    /** Загружает точки для конкретных границ с пагинацией и защитой от зависаний */
    async fetchPointsForBounds(bounds, signal) {
        const current = bounds;
        // Если предыдущих границ нет (первый запуск) — даём фиктивный prev, чтобы получить все точки
        const prev = this.prevBounds
            ? this.prevBounds.current
            : {currentTopRightPoint: [0, 0], currentBottomLeftPoint: [0, 0]};
        this.prevBounds = {current, prev};

        let page = 1;
        let totalPages = 1;

        while (page <= totalPages) {
            if (signal.aborted) {
                console.log('Запрос отменён (смена границ)');
                return;
            }

            const timeoutController = new AbortController();
            const timeoutId = setTimeout(() => timeoutController.abort(), this.fetchTimeout);

            const onExternalAbort = () => {
                timeoutController.abort();
                clearTimeout(timeoutId);
            };
            signal.addEventListener('abort', onExternalAbort, {once: true});

            try {
                const response = await fetch('https://widget.pochta.ru/api/pvz', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({
                        pageSize: this.pageSize,
                        page,
                        currentTopRightPoint: current.currentTopRightPoint,
                        currentBottomLeftPoint: current.currentBottomLeftPoint,
                        prevTopRightPoint: prev.currentTopRightPoint,
                        prevBottomLeftPoint: prev.currentBottomLeftPoint,
                        pvzType: ['russian_post'],
                    }),
                    signal: timeoutController.signal,
                });

                clearTimeout(timeoutId);
                signal.removeEventListener('abort', onExternalAbort);

                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();

                if (page === 1) {
                    totalPages = data.totalPages || 1;
                    // Если данных нет — не запрашиваем следующие страницы
                    if (!data.data || data.data.length === 0) {
                        totalPages = 0;
                    }
                }

                if (data.data && Array.isArray(data.data)) {
                    this.processNewPoints(data.data);
                }
                page++;
            } catch (err) {
                clearTimeout(timeoutId);
                signal.removeEventListener('abort', onExternalAbort);

                if (signal.aborted || timeoutController.signal.aborted) {
                    console.log('Запрос прерван (таймаут или смена области)');
                    return;
                }
                console.error(`Ошибка загрузки страницы ${page}:`, err);
                break; // при других ошибках прерываем пагинацию
            }
        }
    }

    /** Добавляет в кэш и на карту только новые точки */
    processNewPoints(items) {
        const newPlacemarks = [];
        // Вспомогательный Map для подсчёта дубликатов координат
        const coordCounter = new Map(); // ключ: "lat,lng" -> количество уже добавленных

        for (const item of items) {
            if (!item.geo || !item.geo.coordinates || item.geo.coordinates.length < 2) continue;
            const [lng, lat] = item.geo.coordinates;
            if (typeof lng !== 'number' || typeof lat !== 'number' || isNaN(lng) || isNaN(lat)) continue;

            const key = item.id != null ? String(item.id) : `${lng}_${lat}_${item.deliveryPointIndex || ''}`;
            if (this.allPointsMap.has(key)) continue;

            // Проверяем, есть ли уже точки с такими координатами
            const coordKey = `${lat.toFixed(6)},${lng.toFixed(6)}`;
            const count = coordCounter.get(coordKey) || 0;

            let finalLat = lat;
            let finalLng = lng;

            if (count > 0) {
                // Добавляем микро-смещение: случайное в пределах ~0.0001 градуса
                const offsetLat = (Math.random() - 0.5) * 0.0002; // ±0.0001
                const offsetLng = (Math.random() - 0.5) * 0.0002;
                finalLat = lat + offsetLat;
                finalLng = lng + offsetLng;
            }

            coordCounter.set(coordKey, count + 1);

            const coords = [finalLat, finalLng];
            this.allPointsMap.set(key, {id: key, coords});

            const placemark = new ymaps.Placemark(coords, {}, {});
            placemark.events.add('click', () => this.onPointClick(key));
            newPlacemarks.push(placemark);
        }

        if (newPlacemarks.length > 0) {
            this.clusterer.add(newPlacemarks);
        }
    }

    /** Обработчик клика по метке — загружает детали и показывает панель */
    async onPointClick(pointId) {
        // Если панель уже открыта для этой же точки — просто показываем её (вдруг закрыли)
        if (this.activePointId === pointId && this.sidebar && this.sidebar.style.display === 'none') {
            this.sidebar.style.display = 'block';
            return;
        }

        this.activePointId = pointId;

        // Проверяем кэш
        if (this.pointDetailsCache.has(pointId)) {
            this.showSidebar(this.pointDetailsCache.get(pointId));
            return;
        }

        // Показываем индикатор загрузки
        if (this.sidebar) {
            this.sidebar.innerHTML = '<p>Загрузка...</p>';
            this.sidebar.style.display = 'block';
        }

        try {
            const response = await fetch(`https://widget.pochta.ru/api/pvz/${pointId}`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            // Сохраняем в кэш
            this.pointDetailsCache.set(pointId, data);
            this.showSidebar(data);
        } catch (err) {
            console.error('Ошибка загрузки деталей точки:', err);
            if (this.sidebar) {
                this.sidebar.innerHTML = '<p style="color:red;">Ошибка загрузки данных</p>';
            }
        }
    }

    /** Заполняет боковую панель данными */
    showSidebar(data) {
        if (!this.sidebar) return;

        // Адрес
        const addr = data.address || {};
        const addressParts = [
            addr.index || data.deliveryPointIndex,
            addr.region,
            addr.area,
            addr.place,
            addr.street,
            addr.house,
            addr.corpus,
            addr.building,
        ].filter(Boolean);
        const addressStr = addressParts.join(', ') || 'Адрес не указан';

        // Расписание с учётом holidays
        const today = new Date();
        const todayStr = today.toISOString().slice(0, 10); // YYYY-MM-DD
        let scheduleRows = [];

        if (data.holidays && Array.isArray(data.holidays)) {
            const holiday = data.holidays.find(h => h.df <= todayStr && h.ds >= todayStr);
            if (holiday && holiday.work && holiday.work.length > 0) {
                scheduleRows = holiday.work.map(w => {
                    const date = w.dt;
                    const time = (w.st && w.fn) ? `${w.st} - ${w.fn}` : 'выходной';
                    return [date, time];
                });
                scheduleRows.unshift(['🎌 Праздничный график', '']);
            } else {
                scheduleRows = this.parseWorkTime(data.workTime || []);
            }
        } else {
            scheduleRows = this.parseWorkTime(data.workTime || []);
        }

        // Таблица
        const tableHtml = scheduleRows.map(row => {
            const day = row[0] || '';
            const time = row[1] || '';
            return `<tr><td class="day">${day}</td><td class="time">${time}</td></tr>`;
        }).join('');

        const html = `
  <span class="pochta-sidebar-close" style="position:absolute; top:5px; right:10px; cursor:pointer; font-size:20px;">&times;</span>
  <h3 style="margin-top:0;">Индекс: ${data.deliveryPointIndex || '—'}</h3>
  <p><strong>Адрес:</strong> ${addressStr}</p>
  <div class="pochta-worktime">
    <strong>Время работы:</strong>
    <table class="worktime-table" style="border-collapse: collapse; width: 100%; margin-top: 5px;">
      ${tableHtml}
    </table>
  </div>
  <button type="button" type="button" class="btn pochtaru-select-btn" data-point-id="${data.id}" style="margin-top: 10px;">Заберу здесь</button>
`;

        this.sidebar.innerHTML = html;
        this.sidebar.style.display = 'block';

        // Закрытие (крестик)
        this.sidebar.querySelector('.pochta-sidebar-close').addEventListener('click', () => {
            this.sidebar.style.display = 'none';
        });

        // Обработчик кнопки "Заберу здесь"
        const btn = this.sidebar.querySelector('.pochtaru-select-btn');
        if (btn) {
            btn.addEventListener('click', async () => {
                const pointId = btn.getAttribute('data-point-id');
                if (!pointId) return;

                // Используем уже существующую переменную addressStr
                const index = data.deliveryPointIndex || '';

                btn.disabled = true;
                btn.textContent = 'Обрабатывается...';

                try {
                    const response = await fetch('/commerce/delivery/pochtaru/select', {
                        method: 'POST',
                        headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({
                            id: pointId,
                            index: index,
                            address: addressStr,   // <-- правильное имя переменной
                        }),
                    });

                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    const result = await response.json();

                    if (result.status === true) {
                        const event = new CustomEvent('pochtaruPointSelected', {
                            detail: {
                                id: pointId,
                                index: index,
                                address: addressStr,
                                response: result,
                                ...data,
                            },
                        });
                        document.dispatchEvent(event);
                        this.sidebar.style.display = 'none';
                    } else {
                        this.onError('Не удалось выбрать отделение. Попробуйте позже.');
                        btn.disabled = false;
                        btn.textContent = 'Заберу здесь';
                    }
                } catch (err) {
                    console.error('Ошибка при выборе отделения:', err);
                    this.onError('Произошла ошибка. Попробуйте ещё раз.');
                    btn.disabled = false;
                    btn.textContent = 'Заберу здесь';
                }
            });
        }
    }

    /** Парсит строки workTime в массив [день, время] */
    parseWorkTime(workTimeArray) {
        const daysMap = {
            'пн': 'Понедельник',
            'вт': 'Вторник',
            'ср': 'Среда',
            'чт': 'Четверг',
            'пт': 'Пятница',
            'сб': 'Суббота',
            'вс': 'Воскресенье'
        };

        return workTimeArray.map(str => {
            const firstCommaIdx = str.indexOf(', ');
            if (firstCommaIdx === -1) return [str, ''];

            const dayAbbr = str.substring(0, firstCommaIdx);
            const timeRaw = str.substring(firstCommaIdx + 2).trim();

            const dayFull = daysMap[dayAbbr] || dayAbbr;
            let time;
            if (timeRaw.startsWith('открыто: ')) {
                time = timeRaw.substring('открыто: '.length);
            } else if (timeRaw === 'выходной') {
                time = 'Выходной';
            } else {
                time = timeRaw;
            }

            return [dayFull, time || 'Выходной'];
        });
    }
}