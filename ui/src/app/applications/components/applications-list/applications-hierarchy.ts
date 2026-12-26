import {AbstractApplication, Application, ApplicationSet, AuthSettings} from '../../../shared/models';
import {AnnotationKeyAppInstance, getApplicationParentRef, TrackingMethodLabel} from '../utils';

// Works out which Application or ApplicationSet manages which, from the metadata the list API returns.
// Free of React and of data loading, so the source of the relations can change without touching the view.

const ANNOTATION_INSTALLATION_ID = 'argocd.argoproj.io/installation-id';

type NodeKind = 'Application' | 'ApplicationSet';

export type HierarchySettings = Pick<AuthSettings, 'controllerNamespace' | 'appLabelKey' | 'trackingMethod' | 'installationID'>;

export interface HierarchyNode {
    /** `<kind>/<namespace>/<name>` */
    key: string;
    resource: AbstractApplication;
    /** Stands in for an ApplicationSet the user can't view, known only from the applications it generated. */
    placeholder: boolean;
    parent?: HierarchyNode;
    children: HierarchyNode[];
}

export interface Hierarchy {
    nodes: Map<string, HierarchyNode>;
    /** The nodes without a visible parent, those that have children first. */
    roots: HierarchyNode[];
}

const nameCollator = new Intl.Collator(undefined, {numeric: true});
const compareNames = (a: HierarchyNode, b: HierarchyNode) => nameCollator.compare(a.resource.metadata.name, b.resource.metadata.name) || (a.key < b.key ? -1 : 1);

const toKey = (kind: string, namespace: string, name: string) => `${kind}/${namespace}/${name}`;

export const nodeKey = (resource: AbstractApplication) => toKey(resource.kind, resource.metadata.namespace, resource.metadata.name);

/**
 * Whether the tracking metadata was written for this very resource by this Argo CD instance, the same check the
 * controller makes. Annotations survive copying a resource, so the copy would otherwise get the original's parent.
 */
function isTrackedHere(resource: AbstractApplication, settings: HierarchySettings) {
    const {annotations, name, namespace} = resource.metadata;
    if (settings.trackingMethod === TrackingMethodLabel) {
        return true;
    }
    if (settings.installationID && annotations?.[ANNOTATION_INSTALLATION_ID] !== settings.installationID) {
        return false;
    }
    const trackingId = annotations?.[AnnotationKeyAppInstance] || '';
    return trackingId.substring(trackingId.indexOf(':') + 1) === `argoproj.io/${resource.kind}:${namespace}/${name}`;
}

function getParent(resource: AbstractApplication, settings: HierarchySettings): {kind: NodeKind; namespace: string; name: string} | null {
    const ref = getApplicationParentRef(resource, settings.appLabelKey, settings.trackingMethod);
    if (!ref || (ref.kind === 'Application' && !isTrackedHere(resource, settings))) {
        return null;
    }
    // An instance name without a namespace means the control plane's namespace.
    return {kind: ref.kind, name: ref.name, namespace: ref.namespace || settings.controllerNamespace || resource.metadata.namespace};
}

function createPlaceholder(namespace: string, name: string): ApplicationSet {
    return {kind: 'ApplicationSet', metadata: {name, namespace, creationTimestamp: ''}, spec: {}, status: {}};
}

/** Detaches one node of every loop from its parent, always the same one, so that all nodes hang below a root. */
function breakLoops(nodes: Iterable<HierarchyNode>) {
    const done = new Set<HierarchyNode>();
    for (const start of nodes) {
        const path = new Set<HierarchyNode>();
        let node: HierarchyNode | undefined = start;
        while (node && !done.has(node) && !path.has(node)) {
            path.add(node);
            node = node.parent;
        }
        if (node && path.has(node)) {
            const walked = [...path];
            const loop = walked.slice(walked.indexOf(node));
            loop.reduce((lowest, item) => (item.key < lowest.key ? item : lowest)).parent = undefined;
        }
        path.forEach(item => done.add(item));
    }
}

export function buildHierarchy(apps: Application[], appSets: ApplicationSet[], settings: HierarchySettings): Hierarchy {
    const nodes = new Map<string, HierarchyNode>();
    const add = (resource: AbstractApplication, placeholder = false) => {
        const node: HierarchyNode = {key: nodeKey(resource), resource, placeholder, children: []};
        nodes.set(node.key, node);
        return node;
    };
    apps.forEach(app => add(app));
    appSets.forEach(appSet => add(appSet));

    for (const node of [...nodes.values()]) {
        const parent = getParent(node.resource, settings);
        if (parent) {
            node.parent = nodes.get(toKey(parent.kind, parent.namespace, parent.name));
            if (!node.parent && parent.kind === 'ApplicationSet') {
                node.parent = add(createPlaceholder(parent.namespace, parent.name), true);
            }
        }
    }
    breakLoops(nodes.values());

    const roots: HierarchyNode[] = [];
    nodes.forEach(node => (node.parent ? node.parent.children : roots).push(node));
    nodes.forEach(node => node.children.sort(compareNames));
    roots.sort((a, b) => Number(b.children.length > 0) - Number(a.children.length > 0) || compareNames(a, b));
    return {nodes, roots};
}

/** The nodes from the root down to and including the given one. */
export function pathTo(node: HierarchyNode): HierarchyNode[] {
    const path: HierarchyNode[] = [];
    for (let item: HierarchyNode | undefined = node; item; item = item.parent) {
        path.unshift(item);
    }
    return path;
}
