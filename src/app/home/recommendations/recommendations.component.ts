import { NgOptimizedImage } from '@angular/common';
import {
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  resource,
  signal,
  viewChildren,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { GridItemDirective } from 'src/app/shared/grid/grid-item.directive';
import { LanguageService } from 'src/app/shared/language.service';
import { SupabaseService } from 'src/app/shared/supabase.service';
import { ActionButtonComponent } from '../action-button/action-button.component';

/**
 * A recommendation as the tile displays it, in the active language
 */
interface DisplayedRecommendation {
  /** Id of the recommendation */
  id: string;

  /** Full name of its author */
  name: string;

  /** Drawing of its author's head */
  avatar: string;

  /** Text of the recommendation */
  text: string;

  /** Link to the recommendation on LinkedIn, where it can be read in full */
  link: string | null;
}

/**
 * Where a disc of the wheel stands: in the middle, on one side of it, or hidden behind a side
 */
type WheelPlace = 'previous' | 'selected' | 'next' | 'hidden';

/**
 * A disc of the wheel, showing the head of a recommendation's author
 */
interface WheelDisc {
  /**
   * Turn of the wheel at which this disc stands in the middle, which keeps the same element for it
   * while the wheel turns, so that it slides to its new place
   */
  turn: number;

  /** Place relative to the middle: 0 in it, -1 and 1 on its sides, -2 and 2 hidden behind them */
  offset: number;

  /** Where it stands */
  place: WheelPlace;

  /** Recommendation whose author's head it shows */
  recommendation: DisplayedRecommendation;
}

/**
 * Places of the discs relative to the middle one. The hidden ones at -2 and 2 are already there
 * when the wheel turns, so that they come out from behind a side instead of popping in.
 */
const DISC_OFFSETS = [-2, -1, 0, 1, 2];

/**
 * Drawing displayed for an author who has none
 */
const DEFAULT_AVATAR = 'photos/empty-avatar.webp';

/**
 * Number given to the next tile, so that each one has its own element ids
 */
let nextRecommendationsId = 0;

/**
 * Index of a list that a turn of the wheel points at, wrapping around both of its ends
 * @param turn turn of the wheel, negative when it was turned backwards
 * @param count length of the list, above 0
 */
function wrap(turn: number, count: number): number {
  return ((turn % count) + count) % count;
}

/**
 * Tile showing the LinkedIn recommendations of my ex-colleagues
 */
@Component({
  selector: 'app-recommendations',
  imports: [ActionButtonComponent, NgOptimizedImage, TranslocoPipe],
  templateUrl: './recommendations.component.html',
  styleUrl: './recommendations.component.scss',
})
export class RecommendationsComponent extends GridItemDirective {
  /**
   * Database service
   */
  private readonly supabaseService = inject(SupabaseService);

  /**
   * Single source of truth for the active language
   */
  private readonly languageService = inject(LanguageService);

  /**
   * Recommendations with their text in every language, fetched once
   */
  private readonly recommendationsResource = resource({
    loader: () => this.supabaseService.getRecommendations(),
  });

  /**
   * Recommendations in the active language, empty until they are loaded
   */
  protected readonly recommendations = computed<DisplayedRecommendation[]>(
    () => {
      if (!this.recommendationsResource.hasValue()) return [];

      const lang = this.languageService.currentLang();
      return this.recommendationsResource.value().map(recommendation => {
        const { coworker, localizedText } = recommendation;
        return {
          id: recommendation.id,
          name: [coworker.firstname, coworker.lastname]
            .filter(Boolean)
            .join(' '),
          avatar: coworker.avatar_head ?? DEFAULT_AVATAR,
          text:
            localizedText?.[lang] ??
            localizedText?.en ??
            localizedText?.fr ??
            '',
          link: recommendation.link,
        };
      });
    }
  );

  /**
   * Number of turns given to the wheel since the first recommendation, negative when it was turned
   * backwards: it keeps growing past the last recommendation, so that the discs always slide the
   * way the wheel turns
   */
  private readonly turns = signal(0);

  /**
   * Way the wheel was last turned (1 forwards, -1 backwards), which the selected recommendation
   * comes in from; 0 until a visitor turns it
   */
  protected readonly direction = signal<-1 | 0 | 1>(0);

  /**
   * Index of the displayed recommendation
   */
  protected readonly selectedIndex = computed(() => {
    const count = this.recommendations().length;
    return count ? wrap(this.turns(), count) : 0;
  });

  /**
   * Discs of the wheel, from left to right. The side ones show up once there are recommendations to
   * put on them: the next one from 2 recommendations, the previous one from 3, so that a head is
   * never displayed twice.
   */
  protected readonly discs = computed<WheelDisc[]>(() => {
    const recommendations = this.recommendations();
    const count = recommendations.length;
    if (!count) return [];

    const turns = this.turns();
    return DISC_OFFSETS.map(offset => ({
      turn: turns + offset,
      offset,
      place: this.placeOf(offset, count),
      recommendation: recommendations[wrap(turns + offset, count)],
    }));
  });

  /**
   * Recommendation on the left side of the wheel, null when there is none
   */
  protected readonly previous = computed(() => this.sideRecommendation(-1));

  /**
   * Recommendation on the right side of the wheel, null when there is none
   */
  protected readonly next = computed(() => this.sideRecommendation(1));

  /**
   * Prefix of the ids of the tile's elements
   */
  private readonly idPrefix = `recommendations-${nextRecommendationsId++}`;

  /**
   * Id of the sticker label, which names the wheel
   */
  protected readonly labelId = `${this.idPrefix}-label`;

  /**
   * Id of the panels, which the buttons of the wheel change
   */
  protected readonly panelsId = `${this.idPrefix}-panels`;

  /**
   * Quotes of the recommendations, whose number of lines follows their height
   */
  private readonly quotes = viewChildren<ElementRef<HTMLElement>>('quote');

  /**
   * Fits the number of lines of each quote to its height, which changes with the screen width and
   * when a visitor resizes the tile
   */
  constructor() {
    super();
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) this.fitLines(entry.target as HTMLElement);
    });
    inject(DestroyRef).onDestroy(() => observer.disconnect());

    afterRenderEffect(() => {
      observer.disconnect();
      for (const quote of this.quotes()) observer.observe(quote.nativeElement);
    });
  }

  /**
   * Turns the wheel by one disc, bringing the next or previous head to the middle and displaying
   * its recommendation
   * @param direction 1 to bring the next head, -1 the previous one
   */
  protected turn(direction: -1 | 1): void {
    this.direction.set(direction);
    this.turns.update(turns => turns + direction);
  }

  /**
   * Where a disc stands on the wheel
   * @param offset place of the disc relative to the middle
   * @param count number of recommendations
   */
  private placeOf(offset: number, count: number): WheelPlace {
    if (offset === 0) return 'selected';
    if (offset === 1 && count >= 2) return 'next';
    if (offset === -1 && count >= 3) return 'previous';
    return 'hidden';
  }

  /**
   * Recommendation on a side of the wheel, null when the disc there is hidden
   * @param offset -1 for the left side, 1 for the right one
   */
  private sideRecommendation(offset: -1 | 1): DisplayedRecommendation | null {
    const disc = this.discs().find(disc => disc.offset === offset);
    return disc && disc.place !== 'hidden' ? disc.recommendation : null;
  }

  /**
   * Gives the text of a quote as many lines as its height has room for: the last one ends with an
   * ellipsis when the text is longer
   * @param quote element of the quote, whose first child holds the text
   */
  private fitLines(quote: HTMLElement): void {
    const text = quote.firstElementChild;
    if (!text) return;

    const lineHeight = parseFloat(getComputedStyle(text).lineHeight);
    if (!lineHeight) return;

    const lines = Math.max(1, Math.floor(quote.clientHeight / lineHeight));
    quote.style.setProperty('--recommendations-lines', `${lines}`);
  }
}
