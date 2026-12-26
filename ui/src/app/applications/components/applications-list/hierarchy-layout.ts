import {HierarchyNode} from './applications-hierarchy';

// Places the nodes the way the resource tree does: levels from left to right, a parent centered on its children.
// Every node has one parent at most, so a single pass is enough and stays fast with thousands of applications.

export const NODE_WIDTH = 282;
export const NODE_HEIGHT = 52;
const LEVEL_GAP = 80;
const NODE_GAP = 25;
// The round icon of a root sticks out of its node.
const MARGIN_LEFT = 20;

export interface PlacedNode {
    node: HierarchyNode;
    x: number;
    y: number;
}

export interface Line {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}

export interface Edge {
    key: string;
    lines: Line[];
}

export interface HierarchyLayout {
    nodes: PlacedNode[];
    edges: Edge[];
    width: number;
    height: number;
}

function connect(parent: PlacedNode, child: PlacedNode): Edge {
    const start = {x: parent.x + NODE_WIDTH, y: parent.y + NODE_HEIGHT / 2};
    const end = {x: child.x, y: child.y + NODE_HEIGHT / 2};
    const bend = (start.x + end.x) / 2;
    const lines = [{x1: start.x, y1: start.y, x2: bend, y2: start.y}];
    if (start.y !== end.y) {
        lines.push({x1: bend, y1: start.y, x2: bend, y2: end.y});
    }
    lines.push({x1: bend, y1: end.y, x2: end.x, y2: end.y});
    return {key: child.node.key, lines};
}

export function layoutHierarchy(roots: HierarchyNode[], getChildren: (node: HierarchyNode) => HierarchyNode[]): HierarchyLayout {
    const nodes: PlacedNode[] = [];
    const edges: Edge[] = [];
    let width = 0;
    let nextY = 0;

    const place = (node: HierarchyNode, depth: number): PlacedNode => {
        const placed: PlacedNode = {node, x: MARGIN_LEFT + depth * (NODE_WIDTH + LEVEL_GAP), y: 0};
        nodes.push(placed);
        width = Math.max(width, placed.x + NODE_WIDTH);
        const children = getChildren(node).map(child => place(child, depth + 1));
        if (children.length === 0) {
            placed.y = nextY;
            nextY += NODE_HEIGHT + NODE_GAP;
        } else {
            placed.y = (children[0].y + children[children.length - 1].y) / 2;
            children.forEach(child => edges.push(connect(placed, child)));
        }
        return placed;
    };
    roots.forEach(root => place(root, 0));

    return {nodes, edges, width, height: Math.max(0, nextY - NODE_GAP)};
}
