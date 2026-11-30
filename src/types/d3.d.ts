declare module 'd3' {
  export interface SimulationNodeDatum {
    index?: number;
    x?: number;
    y?: number;
    vx?: number;
    vy?: number;
    fx?: number | null;
    fy?: number | null;
  }

  export interface SimulationLinkDatum<NodeDatum extends SimulationNodeDatum> {
    source: NodeDatum | string | number;
    target: NodeDatum | string | number;
    index?: number;
  }

  export interface Force<NodeDatum extends SimulationNodeDatum> {
    (alpha: number): void;
    initialize?(nodes: NodeDatum[]): void;
  }

  export interface ForceLink<
    NodeDatum extends SimulationNodeDatum,
    LinkDatum extends SimulationLinkDatum<NodeDatum>
  > extends Force<NodeDatum> {
    id(accessor: (d: NodeDatum, i: number, nodesData: NodeDatum[]) => string | number): this;
    distance(distance: number | ((d: LinkDatum) => number)): this;
    strength(strength: number | ((d: LinkDatum) => number)): this;
    links(links: LinkDatum[]): this;
  }

  export interface ForceManyBody<NodeDatum extends SimulationNodeDatum> extends Force<NodeDatum> {
    strength(strength: number | ((d: NodeDatum) => number)): this;
  }

  export interface ForceCollide<NodeDatum extends SimulationNodeDatum> extends Force<NodeDatum> {
    radius(radius: number | ((d: NodeDatum) => number)): this;
    iterations(iterations: number): this;
  }

  export interface Simulation<
    NodeDatum extends SimulationNodeDatum,
    _LinkDatum extends SimulationLinkDatum<NodeDatum> = SimulationLinkDatum<NodeDatum>
  > {
    nodes(): NodeDatum[];
    nodes(nodes: NodeDatum[]): this;
    force<F extends Force<NodeDatum>>(name: string): F | undefined;
    force(name: string, force: Force<NodeDatum> | null): this;
    alpha(alpha?: number): this;
    alphaTarget(target?: number): this;
    alphaDecay(decay?: number): this;
    restart(): this;
    stop(): this;
    tick(iterations?: number): this;
    on(typenames: string, listener: (() => void) | null): this;
  }

  export interface ZoomTransform {
    readonly k: number;
    readonly x: number;
    readonly y: number;
    toString(): string;
    apply(point: [number, number]): [number, number];
    invert(point: [number, number]): [number, number];
  }

  export interface D3ZoomEvent<ZoomRefElement extends Element, Datum> {
    target: ZoomBehavior<ZoomRefElement, Datum>;
    type: string;
    transform: ZoomTransform;
    sourceEvent: Event | null;
  }

  export interface ZoomBehavior<ZoomRefElement extends Element, Datum> {
    (selection: Selection<ZoomRefElement, Datum>): void;
    scaleExtent(extent: [number, number]): this;
    on(typenames: string, listener: ((event: D3ZoomEvent<ZoomRefElement, Datum>) => void) | null): this;
    transform(selection: Selection<ZoomRefElement, Datum>, transform: ZoomTransform): void;
  }

  export interface D3DragEvent<GElement extends Element, Datum, Subject> {
    target: DragBehavior<GElement, Datum, Subject>;
    type: string;
    subject: Subject;
    x: number;
    y: number;
    dx: number;
    dy: number;
    active: number;
    sourceEvent: Event;
  }

  export interface DragBehavior<GElement extends Element, Datum, Subject> {
    (selection: Selection<GElement, Datum>): void;
    on(typenames: string, listener: ((event: D3DragEvent<GElement, Datum, Subject>, d: Datum) => void) | null): this;
  }

  export interface Selection<GElement extends Element | null, Datum> {
    select<DescElement extends Element>(selector: string): Selection<DescElement | null, Datum>;
    selectAll<DescElement extends Element, ChildDatum = unknown>(selector: string): Selection<DescElement, ChildDatum>;
    data<NewDatum>(
      data: readonly NewDatum[],
      key?: (d: NewDatum, i: number) => string
    ): Selection<GElement, NewDatum>;
    join<K extends keyof SVGElementTagNameMap>(
      onenter: K | ((enter: Selection<GElement, Datum>) => Selection<SVGElementTagNameMap[K], Datum>),
      onupdate?: (update: Selection<GElement, Datum>) => Selection<GElement, Datum> | void,
      onexit?: (exit: Selection<GElement, Datum>) => void
    ): Selection<GElement, Datum>;
    append<K extends keyof SVGElementTagNameMap>(type: K): Selection<SVGElementTagNameMap[K], Datum>;
    attr(name: string, value: string | number | null | ((d: Datum, i: number) => string | number | null)): this;
    style(name: string, value: string | number | null | ((d: Datum, i: number) => string | number | null)): this;
    classed(names: string, value: boolean | ((d: Datum, i: number) => boolean)): this;
    text(value: string | number | null | ((d: Datum, i: number) => string | number | null)): this;
    on(typenames: string, listener: ((event: Event, d: Datum) => void) | null): this;
    call<Args extends unknown[]>(func: (selection: this, ...args: Args) => void, ...args: Args): this;
    remove(): this;
    node(): GElement | null;
    each(func: (this: NonNullable<GElement>, d: Datum, i: number) => void): this;
  }

  export function select<GElement extends Element, Datum = unknown>(node: GElement): Selection<GElement, Datum>;
  export function zoom<ZoomRefElement extends Element, Datum = unknown>(): ZoomBehavior<ZoomRefElement, Datum>;
  export const zoomIdentity: ZoomTransform;
  export function drag<GElement extends Element, Datum, Subject = Datum>(): DragBehavior<GElement, Datum, Subject>;
  export function forceSimulation<NodeDatum extends SimulationNodeDatum>(nodes?: NodeDatum[]): Simulation<NodeDatum>;
  export function forceLink<
    NodeDatum extends SimulationNodeDatum,
    LinkDatum extends SimulationLinkDatum<NodeDatum>
  >(links?: LinkDatum[]): ForceLink<NodeDatum, LinkDatum>;
  export function forceManyBody<NodeDatum extends SimulationNodeDatum>(): ForceManyBody<NodeDatum>;
  export function forceCenter<NodeDatum extends SimulationNodeDatum>(x?: number, y?: number): Force<NodeDatum>;
  export function forceCollide<NodeDatum extends SimulationNodeDatum>(
    radius?: number | ((d: NodeDatum) => number)
  ): ForceCollide<NodeDatum>;
}
