import {Tooltip} from 'argo-ui';
import classNames from 'classnames';
import * as React from 'react';
import Moment from 'react-moment';

import {AuthSettingsCtx, Context} from '../../../shared/context';
import {useViewPreferences} from '../../../shared/hooks/use-view-preferences';
import {ApplicationURLs} from '../application-urls';
import {ResourceIcon} from '../resource-icon';
import {ResourceLabel} from '../resource-label';
import * as AppUtils from '../utils';
import {HierarchyNode, pathTo} from './applications-hierarchy';
import {Edge, layoutHierarchy, NODE_HEIGHT, NODE_WIDTH, PlacedNode} from './hierarchy-layout';
import {HierarchyNodeDetails} from './hierarchy-node-details';
import {AppsHierarchy} from './use-applications-hierarchy';

// Draws with the resource tree's own classes, so that both graphs look the same.
import '../application-resource-tree/application-resource-tree.scss';
import './applications-hierarchy-tree.scss';

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 2;
// Long enough not to flash tooltips while the pointer crosses the graph.
const TOOLTIP_DELAY = 300;
// Lets the tooltip leave the scrolling area of the graph, where a tall one would have to cover its node.
const TOOLTIP_POSITION = {modifiers: {preventOverflow: {boundariesElement: 'viewport'}, flip: {boundariesElement: 'viewport'}}};

interface TreeNodeProps {
    placed: PlacedNode;
    /** Undefined when there is nothing to expand. */
    expanded?: boolean;
    /** Doesn't match the filters, but leads to a node that does. */
    context: boolean;
    onToggle: (key: string) => void;
    /** Called with the key of the node when the pointer or focus enters it, and with null when it leaves. */
    onHover: (key: string | null) => void;
}

const TreeNode = ({placed, expanded, context, onToggle, onHover}: TreeNodeProps) => {
    const ctx = React.useContext(Context);
    const authSettings = React.useContext(AuthSettingsCtx);
    const detailsView = useViewPreferences(pref => pref.appDetails.view);
    const {node, x, y} = placed;
    const {resource, placeholder} = node;
    const {kind, metadata} = resource;
    const name = AppUtils.appQualifiedName(resource, authSettings?.appsInAnyNamespaceEnabled);
    const app = AppUtils.isApp(resource) ? resource : null;
    const appSet = app || placeholder ? null : resource;
    const link = placeholder ? null : AppUtils.getAppListLink(ctx, resource, app ? detailsView : undefined);
    const isRoot = !node.parent && node.children.length > 0;

    return (
        <div
            className={classNames('application-resource-tree__node', {
                'applications-hierarchy__node--placeholder': placeholder,
                'applications-hierarchy__node--context': context
            })}
            style={{left: x, top: y, width: NODE_WIDTH, height: NODE_HEIGHT}}
            onMouseEnter={() => onHover(node.key)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(node.key)}
            onBlur={() => onHover(null)}
            onClick={link ? e => ctx.navigation.goto(link.path, app ? {view: detailsView} : {}, {event: e}) : undefined}>
            <div className={classNames('application-resource-tree__node-kind-icon', {'application-resource-tree__node-kind-icon--big': isRoot})}>
                <ResourceIcon group='argoproj.io' kind={kind} />
                <br />
                {!isRoot && <div className='application-resource-tree__node-kind'>{ResourceLabel({kind})}</div>}
            </div>
            <div className='application-resource-tree__node-content'>
                <div className='application-resource-tree__node-title'>
                    {link ? (
                        <a
                            href={link.href}
                            onClick={e => {
                                // The node around it is clickable too.
                                e.stopPropagation();
                                link.onClick(e);
                            }}>
                            {name}
                        </a>
                    ) : (
                        name
                    )}
                </div>
                <div className='application-resource-tree__node-status-icon'>
                    {app && (
                        <>
                            <AppUtils.HealthStatusIcon state={app.status.health} />
                            <AppUtils.ComparisonStatusIcon status={app.status.sync.status} />
                            <span onClick={e => e.stopPropagation()}>
                                <ApplicationURLs urls={app.status.summary?.externalURLs} />
                            </span>
                        </>
                    )}
                    {appSet && <AppUtils.HealthStatusIcon state={{status: AppUtils.getAppSetHealthStatus(appSet), message: ''}} />}
                </div>
                {expanded !== undefined && (
                    <button
                        type='button'
                        className='application-resource-tree__node--expansion'
                        aria-expanded={expanded}
                        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${name}`}
                        onClick={e => {
                            e.stopPropagation();
                            onToggle(node.key);
                        }}>
                        <i className={expanded ? 'fa fa-minus' : 'fa fa-plus'} />
                    </button>
                )}
            </div>
            <div className='application-resource-tree__node-labels'>
                {expanded === false && <span className='application-resource-tree__node-label'>{node.children.length} children</span>}
                {metadata.creationTimestamp && (
                    <Moment className='application-resource-tree__node-label' fromNow={true} ago={true}>
                        {metadata.creationTimestamp}
                    </Moment>
                )}
            </div>
        </div>
    );
};

const TreeEdge = ({edge}: {edge: Edge}) => (
    <div className='application-resource-tree__edge'>
        {edge.lines.map(({x1, y1, x2, y2}, i) => {
            const length = Math.hypot(x1 - x2, y1 - y2);
            const angle = (Math.atan2(y1 - y2, x1 - x2) * 180) / Math.PI;
            return (
                <div
                    key={i}
                    className='application-resource-tree__line'
                    // Nodes have a 10px margin.
                    style={{width: length, left: (x1 + x2) / 2 - length / 2 + 10, top: (y1 + y2) / 2 + 10, transform: `rotate(${angle}deg)`}}
                />
            );
        })}
    </div>
);

/**
 * One tooltip for the whole graph, over the hovered node. A Tooltip renders its content up front, so one for each node
 * would be slow with many applications.
 */
const NodeTooltip = ({placed}: {placed: PlacedNode}) => {
    // The tooltip is positioned when it shows, from its size at that time, so its content has to be there first.
    const [ready, setReady] = React.useState(false);
    const onRendered = React.useCallback(() => setReady(true), []);
    return (
        <Tooltip content={<HierarchyNodeDetails node={placed.node} onRendered={onRendered} />} visible={ready} interactive={false} maxWidth={500} popperOptions={TOOLTIP_POSITION}>
            <div className='applications-hierarchy__tooltip-anchor' style={{left: placed.x, top: placed.y, width: NODE_WIDTH, height: NODE_HEIGHT}} />
        </Tooltip>
    );
};

/** The matching nodes and all their ancestors, or null to show everything. */
function getVisibleKeys({nodes, matches}: AppsHierarchy) {
    if (!matches) {
        return null;
    }
    const visible = new Set<string>();
    matches.forEach(key => pathTo(nodes.get(key)).forEach(node => visible.add(node.key)));
    return visible;
}

/** Every application and ApplicationSet at once, connected to what manages them, in the style of the resource tree. */
export const ApplicationsHierarchyTree = ({hierarchy}: {hierarchy: AppsHierarchy}) => {
    const [collapsed, setCollapsed] = React.useState<ReadonlySet<string>>(new Set());
    const [zoom, setZoom] = React.useState(1);
    const [hovered, setHovered] = React.useState<string | null>(null);
    const hoverTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
    const scrollRef = React.useRef<HTMLDivElement>(null);
    const graphRef = React.useRef<HTMLDivElement>(null);
    const drag = React.useRef<{x: number; y: number} | null>(null);

    const {matches} = hierarchy;
    const visible = React.useMemo(() => getVisibleKeys(hierarchy), [hierarchy]);
    // While filtering, everything that leads to a match is open: a match hidden in a collapsed node looks like none.
    const isExpanded = (node: HierarchyNode) => !!visible || !collapsed.has(node.key);
    const layout = React.useMemo(() => {
        const show = (nodes: HierarchyNode[]) => (visible ? nodes.filter(node => visible.has(node.key)) : nodes);
        return layoutHierarchy(show(hierarchy.roots), node => (visible || !collapsed.has(node.key) ? show(node.children) : []));
    }, [hierarchy, visible, collapsed]);

    const toggle = React.useCallback(
        (key: string) =>
            setCollapsed(current => {
                const next = new Set(current);
                if (!next.delete(key)) {
                    next.add(key);
                }
                return next;
            }),
        []
    );
    const hover = React.useCallback((key: string | null) => {
        clearTimeout(hoverTimer.current);
        if (key) {
            hoverTimer.current = setTimeout(() => setHovered(key), TOOLTIP_DELAY);
        } else {
            setHovered(null);
        }
    }, []);
    React.useEffect(() => () => clearTimeout(hoverTimer.current), []);
    // Looked up in the layout, so the tooltip follows live updates and goes away with its node.
    const hoveredNode = hovered && layout.nodes.find(placed => placed.node.key === hovered);

    const collapseAll = () => setCollapsed(new Set([...hierarchy.nodes.values()].filter(node => node.children.length > 0).map(node => node.key)));
    const changeZoom = (step: number) => setZoom(current => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round((current + step) * 10) / 10)));
    const stopDrag = () => {
        drag.current = null;
    };

    return (
        <div className='applications-hierarchy'>
            <div className='graph-options-panel'>
                <a className='group-nodes-button' onClick={() => setCollapsed(new Set())} title='Expand all'>
                    <i className='fa fa-plus fa-fw' />
                </a>
                <a className='group-nodes-button' onClick={collapseAll} title='Collapse all'>
                    <i className='fa fa-minus fa-fw' />
                </a>
                <span className='separator' />
                <span>
                    <a className='group-nodes-button' onClick={() => changeZoom(0.1)} title='Zoom in'>
                        <i className='fa fa-search-plus fa-fw' />
                    </a>
                    <a className='group-nodes-button' onClick={() => changeZoom(-0.1)} title='Zoom out'>
                        <i className='fa fa-search-minus fa-fw' />
                    </a>
                    <div className='zoom-value'>{(zoom * 100).toFixed(0)}%</div>
                </span>
            </div>
            <div className='applications-hierarchy__scroll' ref={scrollRef}>
                {/* As in the resource tree, dragging the background moves the graph. */}
                <div
                    ref={graphRef}
                    className='application-resource-tree'
                    style={{width: layout.width + 40, height: layout.height + 60, transformOrigin: '0 0', transform: `scale(${zoom})`}}
                    onPointerDown={e => {
                        if (e.target === graphRef.current) {
                            drag.current = {x: e.clientX, y: e.clientY};
                        }
                    }}
                    onPointerMove={e => {
                        if (drag.current) {
                            scrollRef.current?.scrollBy(drag.current.x - e.clientX, drag.current.y - e.clientY);
                            drag.current = {x: e.clientX, y: e.clientY};
                        }
                    }}
                    onPointerUp={stopDrag}
                    onPointerLeave={stopDrag}>
                    {layout.nodes.map(placed => (
                        <TreeNode
                            key={placed.node.key}
                            placed={placed}
                            expanded={placed.node.children.length > 0 && !visible ? isExpanded(placed.node) : undefined}
                            context={!!matches && !matches.has(placed.node.key)}
                            onToggle={toggle}
                            onHover={hover}
                        />
                    ))}
                    {hoveredNode && <NodeTooltip key={hoveredNode.node.key} placed={hoveredNode} />}
                    {layout.edges.map(edge => (
                        <TreeEdge key={edge.key} edge={edge} />
                    ))}
                </div>
            </div>
        </div>
    );
};
