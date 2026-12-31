/**
 * DOM tag/attribute/event policy, URL XSS guards, and live wire protocol constants.
 */

import { makeMap } from './base';

export const isOn = (key: string): boolean =>
  key.charCodeAt(0) === 111 /* o */ &&
  key.charCodeAt(1) === 110 /* n */ &&
  key.charCodeAt(2) >= 65 &&
  key.charCodeAt(2) <= 90;

/** Unambiguous DOM styling/identity attributes eligible for single-root component fallthrough. */
export function isFallthroughAttr(key: string): boolean {
  return (
    key === 'class' ||
    key === 'className' ||
    key === 'style' ||
    key === 'id' ||
    key === 'role' ||
    key === 'tabIndex' ||
    key === 'tabindex' ||
    key.startsWith('aria-') ||
    key.startsWith('data-')
  );
}

/** Returns true if `props` contains any own key eligible for single-root fallthrough. */
export function hasFallthroughCandidate(props: object, includeRef = false): boolean {
  for (const key of Reflect.ownKeys(props)) {
    if (typeof key === 'string' && ((includeRef && key === 'ref') || isFallthroughAttr(key))) {
      return true;
    }
  }
  return false;
}

// Live compile/hydration protocol constants (Solid 1 single-marker model).
export const SLOT_OPEN = '<!--$-->' as const;
export const SLOT_CLOSE = '<!--/-->' as const;
export const SPREAD_NAME = '_$spread$' as const;

const specialBooleanAttrs =
  'itemscope,allowfullscreen,formnovalidate,ismap,nomodule,novalidate,readonly';

export const isBooleanAttr: (key: string) => boolean = /*@__PURE__*/ makeMap(
  `${specialBooleanAttrs},async,autofocus,autoplay,controls,default,defer,disabled,hidden,inert,loop,open,required,reversed,scoped,seamless,checked,muted,multiple,selected`,
);

export function includeBooleanAttr(value: unknown): boolean {
  return !!value || value === '';
}

const unsafeAttrCharRE = /[\t\n\f\r "'/<=>]/;
const MAX_ATTR_CACHE_SIZE = 1000;

const urlAttributes = new Set([
  'href',
  'src',
  'xlink:href',
  'action',
  'formaction',
  'poster',
  'data',
]);

// Raw-name cache packs unsafeName/drop/boolean/url bits so SSR attr safety and
// URL checks share a single lookup without repeated toLowerCase() or regex scans.
const enum AttrMeta {
  Unsafe = 1,
  Drop = 2,
  Boolean = 4,
  Url = 8,
}
const attrMetaCache = new Map<string, number>();

function getAttrMeta(name: string): number {
  const cached = attrMetaCache.get(name);
  if (cached !== undefined) return cached;

  const lower = name.toLowerCase();
  const unsafe = name === '' || unsafeAttrCharRE.test(name);
  let meta = unsafe ? AttrMeta.Unsafe : 0;

  if (
    unsafe ||
    lower.startsWith('on') ||
    lower === 'innerhtml' ||
    lower === 'outerhtml' ||
    lower === 'srcdoc'
  ) {
    meta |= AttrMeta.Drop;
  } else if (isBooleanAttr(lower)) {
    meta |= AttrMeta.Boolean;
  } else if (urlAttributes.has(lower)) {
    meta |= AttrMeta.Url;
  }

  if (attrMetaCache.size < MAX_ATTR_CACHE_SIZE) attrMetaCache.set(name, meta);
  return meta;
}

export const isDroppedAttr = (name: string): boolean => (getAttrMeta(name) & AttrMeta.Drop) !== 0;

/** Pure check for whether an attribute name is safe to emit in SSR markup. */
export function isSSRSafeAttrName(name: string): boolean {
  return (getAttrMeta(name) & AttrMeta.Unsafe) === 0;
}

/** Returns whether an attribute can navigate to or load a URL. */
export function isUrlAttribute(name: string): boolean {
  return (getAttrMeta(name) & AttrMeta.Url) !== 0;
}

const MARKUP_DATA_MIME_TYPES = new Set(['text/html', 'text/xml', 'application/xml']);
// Browsers ignore ASCII whitespace and control characters while resolving URL protocols.
// eslint-disable-next-line no-control-regex
const ASCII_WHITESPACE_AND_CONTROL_RE = /[\u0000-\u0020\u007F]/g;

/** Returns whether a URL can execute script or carry markup. */
export function isUnsafeUrl(value: string): boolean {
  const normalized = value.replaceAll(ASCII_WHITESPACE_AND_CONTROL_RE, '').toLowerCase();

  if (normalized.startsWith('javascript:') || normalized.startsWith('vbscript:')) {
    return true;
  }
  if (!normalized.startsWith('data:')) return false;

  const mimeType = normalized.slice(5).split(/[;,]/, 1)[0];
  return MARKUP_DATA_MIME_TYPES.has(mimeType) || mimeType.endsWith('+xml');
}

export const propsToAttrMap: Record<string, string | undefined> = /* @__PURE__ */ Object.assign(
  Object.create(null) as Record<string, string | undefined>,
  {
    acceptCharset: 'accept-charset',
    className: 'class',
    htmlFor: 'for',
    httpEquiv: 'http-equiv',
    tabIndex: 'tabindex',
  },
);

export function normalizeAttrName(name: string): string {
  return propsToAttrMap[name] ?? name;
}

const HTML_TAGS =
  'html,body,base,head,link,meta,style,title,address,article,aside,footer,' +
  'header,hgroup,h1,h2,h3,h4,h5,h6,nav,section,div,dd,dl,dt,figcaption,' +
  'figure,picture,hr,img,li,main,ol,p,pre,ul,a,b,abbr,bdi,bdo,br,cite,code,' +
  'data,dfn,em,i,kbd,mark,q,rp,rt,ruby,s,samp,small,span,strong,sub,sup,' +
  'time,u,var,wbr,area,audio,map,track,video,embed,object,param,source,' +
  'canvas,script,noscript,del,ins,caption,col,colgroup,table,thead,tbody,td,' +
  'th,tr,button,datalist,fieldset,form,input,label,legend,meter,optgroup,' +
  'option,output,progress,select,textarea,details,dialog,menu,' +
  'summary,template,blockquote,iframe,tfoot';

const SVG_TAGS =
  'svg,animate,animateMotion,animateTransform,circle,clipPath,color-profile,' +
  'defs,desc,discard,ellipse,feBlend,feColorMatrix,feComponentTransfer,' +
  'feComposite,feConvolveMatrix,feDiffuseLighting,feDisplacementMap,' +
  'feDistantLight,feDropShadow,feFlood,feFuncA,feFuncB,feFuncG,feFuncR,' +
  'feGaussianBlur,feImage,feMerge,feMergeNode,feMorphology,feOffset,' +
  'fePointLight,feSpecularLighting,feSpotLight,feTile,feTurbulence,filter,' +
  'foreignObject,g,hatch,hatchpath,image,line,linearGradient,marker,mask,' +
  'mesh,meshgradient,meshpatch,meshrow,metadata,mpath,path,pattern,' +
  'polygon,polyline,radialGradient,rect,set,solidcolor,stop,switch,symbol,' +
  'text,textPath,title,tspan,unknown,use,view';

const MATH_TAGS =
  'annotation,annotation-xml,maction,maligngroup,malignmark,math,menclose,' +
  'merror,mfenced,mfrac,mfraction,mglyph,mi,mlabeledtr,mlongdiv,' +
  'mmultiscripts,mn,mo,mover,mpadded,mphantom,mprescripts,mroot,mrow,ms,' +
  'mscarries,mscarry,msgroup,msline,mspace,msqrt,msrow,mstack,mstyle,msub,' +
  'msubsup,msup,mtable,mtd,mtext,mtr,munder,munderover,none,semantics';

const DELEGATED_EVENTS =
  'beforeinput,click,dblclick,contextmenu,focusin,focusout,input,keydown,' +
  'keyup,mousedown,mousemove,mouseout,mouseover,mouseup,pointerdown,' +
  'pointermove,pointerout,pointerover,pointerup,touchend,touchmove,touchstart';

const VOID_TAGS = 'area,base,br,col,embed,hr,img,input,link,meta,param,source,track,wbr';

export const isHTMLTag: (key: string) => boolean = /*@__PURE__*/ makeMap(HTML_TAGS);
export const isSVGTag: (key: string) => boolean = /*@__PURE__*/ makeMap(SVG_TAGS);
export const isMathMLTag: (key: string) => boolean = /*@__PURE__*/ makeMap(MATH_TAGS);
export const isSelfClosingTag: (key: string) => boolean = /*@__PURE__*/ makeMap(VOID_TAGS);
export const isDelegatedEvent: (key: string) => boolean = /*@__PURE__*/ makeMap(DELEGATED_EVENTS);
