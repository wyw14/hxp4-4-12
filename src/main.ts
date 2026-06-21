import { CRTRenderer } from './renderer';
import { AudioManager } from './audio';
import { KnobController, type KnobParam } from './knobs';
import {
  findBestSignalMatch,
  getSignalColor,
  WeatherSystem,
  lerp,
  type SignalMatch
} from './signal';
import type { Signal, SignalsData, TunerState, WeatherOffset, ChannelCard } from './types';

class Game {
  private renderer: CRTRenderer | null = null;
  private audioManager: AudioManager;
  private knobController: KnobController | null = null;
  private weatherSystem: WeatherSystem | null = null;

  private signals: Signal[] = [];
  private tuner: TunerState = { vhf: 100, uhf: 400, antenna: 180 };
  private weatherOffset: WeatherOffset = { vhfShift: 0, uhfShift: 0, antennaShift: 0 };
  private currentMatch: SignalMatch = { signal: null, strength: 0, vhfMatch: 0, uhfMatch: 0, antennaMatch: 0 };

  private smoothedStrength: number = 0;
  private smoothedDistortion: number = 1;
  private smoothedStatic: number = 1;
  private smoothedVhsTint: number = 0;
  private smoothedSignalColor: [number, number, number] = [0.08, 0.08, 0.1];

  private foundSignals: Set<string> = new Set();
  private signalOverlayActive: boolean = false;
  private binaryStream: string = '';
  private binaryTimer: number = 0;
  private channelCards: ChannelCard[] = [];
  private activeCardId: string | null = null;

  private elements: {
    signalFill: HTMLElement;
    signalOverlay: HTMLElement;
    signalName: HTMLElement;
    signalDescription: HTMLElement;
    binaryStream: HTMLElement;
    foundCount: HTMLElement;
    audioToggle: HTMLButtonElement;
    pinButton: HTMLButtonElement;
    cardsContainer: HTMLElement;
  };

  constructor() {
    this.audioManager = new AudioManager();
    this.elements = this.getElements();
  }

  private getElements() {
    const get = (id: string): HTMLElement => {
      const el = document.getElementById(id);
      if (!el) throw new Error(`Element not found: ${id}`);
      return el;
    };

    return {
      signalFill: get('signalFill'),
      signalOverlay: get('signalOverlay'),
      signalName: get('signalOverlay').querySelector('.signal-name') as HTMLElement,
      signalDescription: get('signalOverlay').querySelector('.signal-description') as HTMLElement,
      binaryStream: get('signalOverlay').querySelector('.binary-stream') as HTMLElement,
      foundCount: get('foundCount'),
      audioToggle: get('audioToggle') as HTMLButtonElement,
      pinButton: get('pinButton') as HTMLButtonElement,
      cardsContainer: get('cardsContainer')
    };
  }

  async init(): Promise<void> {
    try {
      const signalsData = await this.loadSignals();
      this.signals = signalsData.signals;
      this.weatherSystem = new WeatherSystem(signalsData.weatherConfig);
    } catch (e) {
      console.error('Failed to load signals:', e);
      return;
    }

    const canvas = document.getElementById('glCanvas') as HTMLCanvasElement;
    this.renderer = new CRTRenderer(canvas);

    this.knobController = new KnobController([
      {
        param: 'vhf',
        element: document.getElementById('vhfKnob')!,
        valueElement: document.getElementById('vhfValue')!,
        min: 0,
        max: 250,
        initialValue: 100,
        sensitivity: 0.8
      },
      {
        param: 'uhf',
        element: document.getElementById('uhfKnob')!,
        valueElement: document.getElementById('uhfValue')!,
        min: 100,
        max: 800,
        initialValue: 400,
        sensitivity: 1.2
      },
      {
        param: 'antenna',
        element: document.getElementById('antennaKnob')!,
        valueElement: document.getElementById('antennaValue')!,
        min: 0,
        max: 360,
        initialValue: 180,
        sensitivity: 1.5
      }
    ], (param: KnobParam, value: number) => {
      this.tuner[param] = value;
    });

    this.elements.audioToggle.addEventListener('click', async () => {
      if (!this.audioManager['isInitialized']) {
        await this.audioManager.init();
      }
      this.audioManager.resume();
      const enabled = this.audioManager.toggle();
      this.elements.audioToggle.classList.toggle('active', enabled);
    });

    this.elements.pinButton.addEventListener('click', () => {
      this.togglePinCurrentChannel();
    });

    this.renderChannelCards();

    window.addEventListener('resize', () => {
      this.renderer?.resize();
    });

    void this.knobController;

    this.animate();
  }

  private async loadSignals(): Promise<SignalsData> {
    const response = await fetch('/signals.json');
    if (!response.ok) throw new Error('Failed to load signals');
    return response.json();
  }

  private updateSignalMatch(): void {
    this.currentMatch = findBestSignalMatch(this.tuner, this.signals, this.weatherOffset);
  }

  private updateSmoothing(): void {
    const targetStrength = this.currentMatch.strength;
    this.smoothedStrength = lerp(this.smoothedStrength, targetStrength, 0.12);

    const targetDistortion = 1 - this.smoothedStrength * 0.85;
    this.smoothedDistortion = lerp(this.smoothedDistortion, targetDistortion, 0.1);

    const targetStatic = 1 - this.smoothedStrength * 0.7;
    this.smoothedStatic = lerp(this.smoothedStatic, targetStatic, 0.15);

    const targetVhsTint = this.smoothedStrength > 0.4 ? this.smoothedStrength : 0;
    this.smoothedVhsTint = lerp(this.smoothedVhsTint, targetVhsTint, 0.08);

    const targetColor = getSignalColor(this.currentMatch.signal, this.smoothedStrength);
    this.smoothedSignalColor = [
      lerp(this.smoothedSignalColor[0], targetColor[0], 0.1),
      lerp(this.smoothedSignalColor[1], targetColor[1], 0.1),
      lerp(this.smoothedSignalColor[2], targetColor[2], 0.1)
    ];
  }

  private updateUI(): void {
    const fillPercent = Math.min(100, this.smoothedStrength * 100);
    this.elements.signalFill.style.width = `${fillPercent.toFixed(1)}%`;

    const shouldShowOverlay = this.smoothedStrength > 0.7;
    if (shouldShowOverlay !== this.signalOverlayActive) {
      this.signalOverlayActive = shouldShowOverlay;
      this.elements.signalOverlay.classList.toggle('active', shouldShowOverlay);
    }

    if (shouldShowOverlay && this.currentMatch.signal) {
      const signal = this.currentMatch.signal;
      this.elements.signalName.textContent = signal.name;
      this.elements.signalDescription.textContent = signal.description;
      this.binaryStream = signal.fragmentPath;

      const isPinned = this.channelCards.some(c => c.signalId === signal.id);
      this.elements.pinButton.classList.toggle('pinned', isPinned);
      this.elements.pinButton.textContent = isPinned ? '📌 PINNED' : '📌 PIN';

      if (!this.foundSignals.has(signal.id)) {
        this.foundSignals.add(signal.id);
        this.elements.foundCount.textContent = `Signals found: ${this.foundSignals.size} / ${this.signals.length}`;
      }
    }

    this.updateActiveCardHighlight();

    this.binaryTimer += 1;
    if (this.binaryTimer > 3 && this.signalOverlayActive) {
      this.binaryTimer = 0;
      const len = this.binaryStream.length;
      const extra = Math.floor(Math.random() * 12) + 4;
      let display = this.binaryStream;
      for (let i = 0; i < extra; i++) {
        display += Math.random() > 0.5 ? '1' : '0';
      }
      this.elements.binaryStream.textContent = display.substring(0, Math.min(len + extra, 80));
    }
  }

  private animate(): void {
    if (this.weatherSystem) {
      const weatherResult = this.weatherSystem.update();
      this.weatherOffset = weatherResult.offset;
      this.updateSignalMatch();
      this.updateSmoothing();

      if (this.renderer) {
        this.renderer.render({
          signalStrength: this.smoothedStrength,
          staticAmount: this.smoothedStatic,
          distortionAmount: this.smoothedDistortion,
          vhsTint: this.smoothedVhsTint,
          signalColor: this.smoothedSignalColor,
          rainIntensity: weatherResult.rainIntensity,
          flash: weatherResult.flash
        });
      }

      this.audioManager.setNoiseIntensity(this.smoothedStrength);
      if (this.currentMatch.signal && this.smoothedStrength > 0.3) {
        const baseFreq = this.currentMatch.signal.id === 'signal_01' ? 220
          : this.currentMatch.signal.id === 'signal_02' ? 440
          : this.currentMatch.signal.id === 'signal_03' ? 660
          : 330;
        const wobble = Math.sin(performance.now() * 0.008) * 15;
        this.audioManager.setSignalTone(baseFreq + wobble, this.smoothedStrength);
      } else {
        this.audioManager.setSignalTone(0, 0);
      }
      this.audioManager.update();

      this.updateUI();
    }

    requestAnimationFrame(() => this.animate());
  }

  private togglePinCurrentChannel(): void {
    if (!this.currentMatch.signal || this.smoothedStrength <= 0.7) {
      return;
    }

    const signal = this.currentMatch.signal;
    const existingIndex = this.channelCards.findIndex(c => c.signalId === signal.id);

    if (existingIndex >= 0) {
      this.channelCards.splice(existingIndex, 1);
    } else {
      const card: ChannelCard = {
        id: `card_${Date.now()}`,
        signalId: signal.id,
        name: signal.name,
        description: signal.description,
        discoveredAt: Date.now(),
        vhf: this.tuner.vhf,
        uhf: this.tuner.uhf,
        antenna: this.tuner.antenna,
        strength: this.smoothedStrength
      };
      this.channelCards.push(card);
    }

    this.renderChannelCards();
  }

  private unpinChannel(cardId: string): void {
    this.channelCards = this.channelCards.filter(c => c.id !== cardId);
    if (this.activeCardId === cardId) {
      this.activeCardId = null;
    }
    this.renderChannelCards();
  }

  private applyCardParams(card: ChannelCard): void {
    this.activeCardId = card.id;
    this.tuner.vhf = card.vhf;
    this.tuner.uhf = card.uhf;
    this.tuner.antenna = card.antenna;
    if (this.knobController) {
      this.knobController.setValue('vhf', card.vhf);
      this.knobController.setValue('uhf', card.uhf);
      this.knobController.setValue('antenna', card.antenna);
    }
  }

  private updateActiveCardHighlight(): void {
    if (!this.currentMatch.signal) {
      if (this.activeCardId !== null) {
        this.activeCardId = null;
        const cards = this.elements.cardsContainer.querySelectorAll('.channel-card');
        cards.forEach(el => el.classList.remove('active'));
      }
      return;
    }

    const matchingCard = this.channelCards.find(c => c.signalId === this.currentMatch.signal!.id);
    const newActiveId = matchingCard ? matchingCard.id : null;
    
    if (newActiveId !== this.activeCardId) {
      this.activeCardId = newActiveId;
      const cards = this.elements.cardsContainer.querySelectorAll('.channel-card');
      cards.forEach(el => {
        el.classList.toggle('active', el.getAttribute('data-card-id') === newActiveId);
      });
    }
  }

  private formatTime(timestamp: number): string {
    const date = new Date(timestamp);
    const hours = date.getHours().toString().padStart(2, '0');
    const minutes = date.getMinutes().toString().padStart(2, '0');
    const seconds = date.getSeconds().toString().padStart(2, '0');
    return `${hours}:${minutes}:${seconds}`;
  }

  private renderChannelCards(): void {
    this.elements.cardsContainer.innerHTML = '';

    if (this.channelCards.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-cards';
      empty.textContent = 'Tune to a signal\nand click 📌 PIN\nto save this channel';
      empty.style.whiteSpace = 'pre-line';
      this.elements.cardsContainer.appendChild(empty);
      return;
    }

    for (const card of this.channelCards) {
      const cardEl = this.createCardElement(card);
      this.elements.cardsContainer.appendChild(cardEl);
    }
  }

  private createCardElement(card: ChannelCard): HTMLElement {
    const el = document.createElement('div');
    el.className = 'channel-card';
    el.setAttribute('data-card-id', card.id);
    if (this.activeCardId === card.id) {
      el.classList.add('active');
    }

    const removeBtn = document.createElement('button');
    removeBtn.className = 'channel-card-remove';
    removeBtn.textContent = '×';
    removeBtn.title = 'Remove';
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.unpinChannel(card.id);
    });
    el.appendChild(removeBtn);

    const nameEl = document.createElement('div');
    nameEl.className = 'channel-card-name';
    nameEl.textContent = card.name;
    el.appendChild(nameEl);

    const descEl = document.createElement('div');
    descEl.className = 'channel-card-description';
    descEl.textContent = card.description;
    el.appendChild(descEl);

    const metaEl = document.createElement('div');
    metaEl.className = 'channel-card-meta';

    const timeEl = document.createElement('span');
    timeEl.className = 'channel-card-time';
    timeEl.textContent = `🕒 ${this.formatTime(card.discoveredAt)}`;
    metaEl.appendChild(timeEl);

    const strengthEl = document.createElement('span');
    strengthEl.className = 'channel-card-strength';
    const strengthBar = document.createElement('div');
    strengthBar.className = 'channel-card-strength-bar';
    const strengthFill = document.createElement('div');
    strengthFill.className = 'channel-card-strength-fill';
    strengthFill.style.width = `${(card.strength * 100).toFixed(0)}%`;
    strengthBar.appendChild(strengthFill);
    strengthEl.appendChild(strengthBar);
    strengthEl.insertAdjacentText('beforeend', `${(card.strength * 100).toFixed(0)}%`);
    metaEl.appendChild(strengthEl);

    el.appendChild(metaEl);

    const paramsEl = document.createElement('div');
    paramsEl.className = 'channel-card-params';

    const vhfParam = document.createElement('div');
    vhfParam.className = 'channel-card-param';
    vhfParam.innerHTML = `<span class="channel-card-param-label">VHF</span>${Math.round(card.vhf).toString().padStart(3, '0')}`;
    paramsEl.appendChild(vhfParam);

    const uhfParam = document.createElement('div');
    uhfParam.className = 'channel-card-param';
    uhfParam.innerHTML = `<span class="channel-card-param-label">UHF</span>${Math.round(card.uhf).toString().padStart(3, '0')}`;
    paramsEl.appendChild(uhfParam);

    const antParam = document.createElement('div');
    antParam.className = 'channel-card-param';
    antParam.innerHTML = `<span class="channel-card-param-label">ANT</span>${Math.round(card.antenna)}°`;
    paramsEl.appendChild(antParam);

    el.appendChild(paramsEl);

    el.addEventListener('click', () => {
      this.applyCardParams(card);
    });

    return el;
  }
}

window.addEventListener('DOMContentLoaded', async () => {
  const game = new Game();
  await game.init();
});
