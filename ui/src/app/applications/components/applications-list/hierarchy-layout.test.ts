import {HierarchyNode} from './applications-hierarchy';
import {layoutHierarchy, NODE_HEIGHT, NODE_WIDTH} from './hierarchy-layout';

const node = (key: string, ...children: HierarchyNode[]) => ({key, children}) as HierarchyNode;
const childrenOf = (item: HierarchyNode) => item.children;

test('centers a parent on its children and overlaps nothing', () => {
    const {nodes} = layoutHierarchy([node('root', node('a', node('a1'), node('a2')), node('b')), node('alone')], childrenOf);
    const at = Object.fromEntries(nodes.map(({node: {key}, x, y}) => [key, {x, y}]));

    expect(at.a.y).toBe((at.a1.y + at.a2.y) / 2);
    expect(at.root.y).toBe((at.a.y + at.b.y) / 2);
    nodes.forEach((first, i) =>
        nodes.slice(i + 1).forEach(second => {
            const apart = Math.abs(first.x - second.x) >= NODE_WIDTH || Math.abs(first.y - second.y) >= NODE_HEIGHT;
            expect([first.node.key, second.node.key, apart]).toEqual([first.node.key, second.node.key, true]);
        })
    );
});

test('connects the right side of a parent to the left side of its child', () => {
    const {nodes, edges} = layoutHierarchy([node('root', node('a'), node('b'))], childrenOf);
    const [root, a] = nodes;

    expect(edges.map(edge => edge.key)).toEqual(['a', 'b']);
    const {lines} = edges[0];
    expect(lines[0]).toMatchObject({x1: root.x + NODE_WIDTH, y1: root.y + NODE_HEIGHT / 2});
    expect(lines[lines.length - 1]).toMatchObject({x2: a.x, y2: a.y + NODE_HEIGHT / 2});
});

test('covers every node with its size', () => {
    const {nodes, width, height} = layoutHierarchy([node('root', node('a'), node('b')), node('alone')], childrenOf);

    expect(width).toBe(Math.max(...nodes.map(({x}) => x + NODE_WIDTH)));
    expect(height).toBe(Math.max(...nodes.map(({y}) => y + NODE_HEIGHT)));
});

test('has no size without nodes', () => {
    expect(layoutHierarchy([], childrenOf)).toEqual({nodes: [], edges: [], width: 0, height: 0});
});
