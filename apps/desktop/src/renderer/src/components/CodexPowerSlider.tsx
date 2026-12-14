import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { ThinkingEffort } from "../store/useAppStore";

export interface PowerEffortOption {
  id: ThinkingEffort;
  label: string;
  short: string;
  desc: string;
  isMax?: boolean;
}

export interface TierVisualConfig {
  colorVar: string;
  gradientVar: string;
  particleCount: number;
  particleDuration: number;
  particleTailPx: number;
}

export const TIER_VISUAL_CONFIG: Record<ThinkingEffort, TierVisualConfig> = {
  min: {
    colorVar: "var(--effort-min)",
    gradientVar: "var(--effort-min-grad)",
    particleCount: 8,
    particleDuration: 2.8,
    particleTailPx: 6,
  },
  low: {
    colorVar: "var(--effort-low)",
    gradientVar: "var(--effort-low-grad)",
    particleCount: 10,
    particleDuration: 2.2,
    particleTailPx: 10,
  },
  med: {
    colorVar: "var(--effort-med)",
    gradientVar: "var(--effort-med-grad)",
    particleCount: 12,
    particleDuration: 1.7,
    particleTailPx: 14,
  },
  high: {
    colorVar: "var(--effort-high)",
    gradientVar: "var(--effort-high-grad)",
    particleCount: 14,
    particleDuration: 1.25,
    particleTailPx: 18,
  },
  max: {
    colorVar: "var(--effort-max)",
    gradientVar: "var(--effort-max-grad)",
    particleCount: 16,
    particleDuration: 0.85,
    particleTailPx: 22,
  },
};

/* -------------------------------------------------------------------------- */
/*  Codex Progressive Brain Icons (5 Reasoning Levels)                        */
/* -------------------------------------------------------------------------- */

const BRAIN_MINIMAL_PATH =
  "M10 5.14295V14.8441M10 5.14295C10 1.98209 14.8475 1.94468 14.8475 5.07797L14.8473 5.1067C17.1367 5.43539 18.0436 7.54498 16.4225 9.14006C17.8633 10.5577 17.3503 13.9054 15.4449 14.6301C14.8475 17.6527 10.8056 18.4821 10 14.8441M10 5.14295C10 1.98209 5.15249 1.94468 5.15249 5.07797L5.15265 5.1067C2.86325 5.43539 1.95642 7.54498 3.57746 9.14006C2.13674 10.5577 2.64974 13.9054 4.5551 14.6301C5.15249 17.6527 9.19444 18.4821 10 14.8441";

const BRAIN_LOW_PATH =
  "M3.57715 9.14006L4.04365 9.61398C4.17064 9.48898 4.24215 9.31824 4.24215 9.14006C4.24215 8.96187 4.17064 8.79114 4.04365 8.66614L3.57715 9.14006ZM5.15176 5.1067L5.2463 5.76495C5.57512 5.71772 5.81866 5.43507 5.81675 5.10288L5.15176 5.1067ZM5.15159 5.07797L4.48658 5.07797L4.4866 5.08179L5.15159 5.07797ZM14.843 5.07797L15.508 5.08179V5.07797H14.843ZM14.8429 5.1067L14.1779 5.10288C14.176 5.43508 14.4195 5.71772 14.7483 5.76495L14.8429 5.1067ZM16.4175 9.14006L15.951 8.66614C15.824 8.79114 15.7525 8.96187 15.7525 9.14006C15.7525 9.31824 15.824 9.48898 15.951 9.61398L16.4175 9.14006ZM15.4402 14.6301L15.2037 14.0085C14.9894 14.0901 14.8322 14.2762 14.7878 14.5012L15.4402 14.6301ZM4.55443 14.6301L5.20682 14.5012C5.16237 14.2762 5.00519 14.0901 4.79089 14.0085L4.55443 14.6301ZM3.09513 8.71956C2.83286 8.97666 2.82866 9.39769 3.08576 9.65997C3.34287 9.92224 3.7639 9.92643 4.02617 9.66933L3.56065 9.19444L3.09513 8.71956ZM5.53312 9.05389C5.90039 9.05389 6.19812 8.75616 6.19812 8.38889C6.19812 8.02162 5.90039 7.72389 5.53312 7.72389V8.38889V9.05389ZM17.915 12.0141C17.915 11.6468 17.6173 11.3491 17.25 11.3491C16.8827 11.3491 16.585 11.6468 16.585 12.0141H17.25H17.915ZM13.5092 13.9616C13.1774 13.804 12.7807 13.9451 12.6231 14.2768C12.4655 14.6085 12.6066 15.0052 12.9383 15.1629L13.2237 14.5622L13.5092 13.9616ZM15.4949 5.16667C15.4949 4.7994 15.1972 4.50167 14.8299 4.50167C14.4626 4.50167 14.1649 4.7994 14.1649 5.16667H14.8299H15.4949ZM13.1847 6.74014C12.8551 6.90215 12.7192 7.30068 12.8813 7.63029C13.0433 7.9599 13.4418 8.09576 13.7714 7.93376L13.4781 7.33695L13.1847 6.74014ZM5.15159 5.07797L4.4866 5.08179L4.48677 5.11052L5.15176 5.1067L5.81675 5.10288L5.81658 5.07415L5.15159 5.07797ZM14.8429 5.1067L15.5078 5.11052L15.508 5.08179L14.843 5.07797L14.178 5.07415L14.1779 5.10288L14.8429 5.1067ZM9.9973 5.14295H9.3323V14.8441H9.9973H10.6623V5.14295H9.9973ZM4.55443 14.6301L3.90204 14.759C4.25458 16.5434 5.63923 17.7323 7.12511 17.8958C7.87456 17.9783 8.64869 17.7972 9.29719 17.2971C9.94516 16.7974 10.4185 16.0183 10.6466 14.9878L9.9973 14.8441L9.34802 14.7004C9.17348 15.4889 8.83979 15.9703 8.48503 16.2439C8.13082 16.517 7.70652 16.6218 7.27056 16.5738C6.38561 16.4764 5.45144 15.7394 5.20682 14.5012L4.55443 14.6301ZM9.9973 14.8441L9.34802 14.9878C9.57611 16.0183 10.0494 16.7974 10.6974 17.2971C11.3459 17.7972 12.12 17.9783 12.8695 17.8958C14.3554 17.7323 15.74 16.5434 16.0926 14.759L15.4402 14.6301L14.7878 14.5012C14.5432 15.7394 13.609 16.4764 12.7241 16.5738C12.2881 16.6218 11.8638 16.517 11.5096 16.2439C11.1548 15.9703 10.8211 15.4889 10.6466 14.7004L9.9973 14.8441ZM3.57715 9.14006L3.11064 8.66614C2.18346 9.57881 1.94764 11.0213 2.15573 12.2555C2.36341 13.4872 3.06063 14.7733 4.31796 15.2516L4.55443 14.6301L4.79089 14.0085C4.14357 13.7623 3.63207 13.0121 3.46722 12.0344C3.3028 11.0592 3.53066 10.1189 4.04365 9.61398L3.57715 9.14006ZM5.15176 5.1067L5.05722 4.44845C3.73212 4.63877 2.69942 5.3659 2.28198 6.39944C1.85534 7.45575 2.141 8.6595 3.11064 9.61398L3.57715 9.14006L4.04365 8.66614C3.39287 8.02554 3.32155 7.37696 3.51519 6.89753C3.71803 6.39533 4.28285 5.90332 5.2463 5.76495L5.15176 5.1067ZM16.4175 9.14006L16.884 9.61398C17.8536 8.6595 18.1393 7.45575 17.7126 6.39944C17.2952 5.3659 16.2625 4.63877 14.9374 4.44846L14.8429 5.1067L14.7483 5.76495C15.7118 5.90332 16.2766 6.39533 16.4794 6.89753C16.6731 7.37696 16.6017 8.02554 15.951 8.66614L16.4175 9.14006ZM15.4402 14.6301L15.6766 15.2516C16.934 14.7733 17.6312 13.4872 17.8389 12.2555C18.047 11.0213 17.8111 9.57881 16.884 8.66614L16.4175 9.14006L15.951 9.61398C16.464 10.1189 16.6918 11.0592 16.5274 12.0344C16.3625 13.0121 15.851 13.7623 15.2037 14.0085L15.4402 14.6301ZM14.843 5.07797H15.508C15.508 4.10693 15.1251 3.33444 14.5176 2.81595C13.9241 2.30945 13.1557 2.07735 12.4131 2.08519C11.6702 2.09304 10.9049 2.34143 10.3156 2.85907C9.71327 3.38814 9.3323 4.1672 9.3323 5.14295H9.9973H10.6623C10.6623 4.53827 10.8871 4.12733 11.1933 3.85831C11.5126 3.57787 11.9587 3.42007 12.4272 3.41512C12.896 3.41017 13.3391 3.55865 13.6542 3.82759C13.9552 4.08455 14.178 4.48236 14.178 5.07797H14.843ZM9.9973 5.14295H10.6623C10.6623 4.1672 10.2813 3.38814 9.67903 2.85907C9.08973 2.34143 8.32438 2.09304 7.58147 2.08519C6.83888 2.07735 6.07048 2.30945 5.47703 2.81595C4.86953 3.33444 4.48659 4.10693 4.48659 5.07797H5.15159H5.81659C5.81659 4.48236 6.03937 4.08455 6.34044 3.82759C6.65556 3.55865 7.09859 3.41017 7.56742 3.41512C8.03594 3.42007 8.48203 3.57787 8.80129 3.85831C9.10756 4.12733 9.3323 4.53827 9.3323 5.14295H9.9973ZM3.56065 9.19444L4.02617 9.66933C4.41526 9.28791 4.94623 9.05389 5.53312 9.05389V8.38889V7.72389C4.58414 7.72389 3.7227 8.10436 3.09513 8.71956L3.56065 9.19444ZM17.25 12.0141H16.585C16.585 13.2042 15.6207 14.1686 14.4316 14.1686V14.8336V15.4986C16.3557 15.4986 17.915 13.9383 17.915 12.0141H17.25ZM14.4316 14.8336V14.1686C14.1002 14.1686 13.788 14.0941 13.5092 13.9616L13.2237 14.5622L12.9383 15.1629C13.3917 15.3783 13.8985 15.4986 14.4316 15.4986V14.8336ZM14.8299 5.16667H14.1649C14.1649 5.85639 13.7666 6.45415 13.1847 6.74014L13.4781 7.33695L13.7714 7.93376C14.791 7.43261 15.4949 6.38243 15.4949 5.16667H14.8299Z";

const BRAIN_MED_PATH =
  "M3.57746 9.14006L4.04387 9.61406C4.17091 9.48906 4.24246 9.31829 4.24246 9.14006C4.24246 8.96183 4.17091 8.79106 4.04387 8.66605L3.57746 9.14006ZM5.15265 5.1067L5.24716 5.76495C5.576 5.71774 5.81955 5.43508 5.81764 5.10288L5.15265 5.1067ZM5.15249 5.07797L4.48747 5.07797L4.4875 5.08179L5.15249 5.07797ZM14.8475 5.07797L15.5125 5.08179V5.07797H14.8475ZM14.8473 5.1067L14.1824 5.10288C14.1805 5.43509 14.424 5.71774 14.7528 5.76495L14.8473 5.1067ZM16.4225 9.14006L15.9561 8.66605C15.8291 8.79106 15.7575 8.96183 15.7575 9.14006C15.7575 9.31829 15.8291 9.48906 15.9561 9.61406L16.4225 9.14006ZM15.4449 14.6301L15.2085 14.0085C14.9942 14.09 14.837 14.2762 14.7925 14.5011L15.4449 14.6301ZM4.5551 14.6301L5.20748 14.5011C5.16302 14.2762 5.00581 14.09 4.79149 14.0085L4.5551 14.6301ZM3.08743 8.71947C2.82511 8.97653 2.82084 9.39756 3.07789 9.65988C3.33494 9.9222 3.75597 9.92647 4.01829 9.66942L3.55286 9.19444L3.08743 8.71947ZM5.52606 9.05389C5.89333 9.05389 6.19106 8.75616 6.19106 8.38889C6.19106 8.02162 5.89333 7.72389 5.52606 7.72389V8.38889V9.05389ZM17.9123 12.0141C17.9123 11.6468 17.6146 11.3491 17.2473 11.3491C16.88 11.3491 16.5823 11.6468 16.5823 12.0141H17.2473H17.9123ZM14.4279 14.1686C14.0606 14.1686 13.7629 14.4663 13.7629 14.8336C13.7629 15.2008 14.0606 15.4986 14.4279 15.4986V14.8336V14.1686ZM7.86868 11.5445C7.53694 11.3869 7.14026 11.5281 6.98267 11.8598C6.82507 12.1915 6.96625 12.5882 7.29799 12.7458L7.58333 12.1452L7.86868 11.5445ZM10.2853 12.7458C10.6171 12.5882 10.7583 12.1915 10.6007 11.8598C10.4431 11.5281 10.0464 11.3869 9.71465 11.5445L10 12.1452L10.2853 12.7458ZM15.4994 5.16667C15.4994 4.7994 15.2017 4.50167 14.8344 4.50167C14.4671 4.50167 14.1694 4.7994 14.1694 5.16667H14.8344H15.4994ZM13.1888 6.7401C12.8592 6.90206 12.7232 7.30057 12.8852 7.6302C13.0472 7.95983 13.4457 8.09576 13.7753 7.9338L13.482 7.33695L13.1888 6.7401ZM11.3077 10.009C11.675 10.009 11.9727 9.71123 11.9727 9.34396C11.9727 8.97669 11.675 8.67896 11.3077 8.67896L11.3077 9.34396L11.3077 10.009ZM5.15249 5.07797L4.4875 5.08179L4.48766 5.11052L5.15265 5.1067L5.81764 5.10288L5.81747 5.07414L5.15249 5.07797ZM14.8473 5.1067L15.5123 5.11052L15.5125 5.08179L14.8475 5.07797L14.1825 5.07415L14.1824 5.10288L14.8473 5.1067ZM4.5551 14.6301L3.90272 14.759C4.25542 16.5436 5.64061 17.7324 7.12679 17.8958C7.8764 17.9783 8.6507 17.7972 9.29938 17.2972C9.94755 16.7975 10.4211 16.0184 10.6493 14.9879L10 14.8441L9.35073 14.7003C9.17613 15.4888 8.84234 15.9702 8.48741 16.2438C8.133 16.517 7.70844 16.6218 7.27219 16.5738C6.38665 16.4764 5.45217 15.7392 5.20748 14.5011L4.5551 14.6301ZM10 14.8441L9.35073 14.9879C9.57891 16.0184 10.0524 16.7975 10.7006 17.2972C11.3493 17.7972 12.1236 17.9783 12.8732 17.8958C14.3594 17.7324 15.7446 16.5436 16.0973 14.759L15.4449 14.6301L14.7925 14.5011C14.5478 15.7392 13.6134 16.4764 12.7278 16.5738C12.2916 16.6218 11.867 16.517 11.5126 16.2438C11.1577 15.9702 10.8239 15.4888 10.6493 14.7003L10 14.8441ZM3.57746 9.14006L3.11104 8.66605C2.18352 9.57872 1.94758 11.0213 2.15576 12.2556C2.36354 13.4874 3.06106 14.7733 4.31871 15.2516L4.5551 14.6301L4.79149 14.0085C4.14378 13.7622 3.63213 13.0119 3.46724 12.0343C3.30276 11.0592 3.53068 10.119 4.04387 9.61406L3.57746 9.14006ZM5.15265 5.1067L5.05814 4.44845C3.73273 4.63874 2.69968 5.36578 2.28207 6.39936C1.85523 7.45578 2.14106 8.65961 3.11104 9.61406L3.57746 9.14006L4.04387 8.66605C3.39282 8.02542 3.32155 7.37692 3.51522 6.89761C3.71811 6.39545 4.28317 5.90335 5.24716 5.76495L5.15265 5.1067ZM16.4225 9.14006L16.889 9.61406C17.8589 8.65961 18.1448 7.45578 17.7179 6.39936C17.3003 5.36578 16.2673 4.63874 14.9419 4.44845L14.8473 5.1067L14.7528 5.76495C15.7168 5.90335 16.2819 6.39545 16.4848 6.89761C16.6785 7.37692 16.6072 8.02543 15.9561 8.66605L16.4225 9.14006ZM15.4449 14.6301L15.6813 15.2516C16.9389 14.7733 17.6365 13.4874 17.8442 12.2556C18.0524 11.0213 17.8165 9.57872 16.889 8.66605L16.4225 9.14006L15.9561 9.61406C16.4693 10.119 16.6972 11.0592 16.5328 12.0343C16.3679 13.0119 15.8562 13.7622 15.2085 14.0085L15.4449 14.6301ZM14.8475 5.07797H15.5125C15.5125 4.10684 15.1294 3.33433 14.5217 2.81587C13.9281 2.30941 13.1595 2.07735 12.4167 2.08519C11.6737 2.09304 10.9081 2.34139 10.3186 2.85899C9.71615 3.38803 9.335 4.16712 9.335 5.14295H10H10.665C10.665 4.53836 10.8898 4.12744 11.1962 3.85839C11.5156 3.57791 11.962 3.42007 12.4308 3.41512C12.8999 3.41017 13.3432 3.55869 13.6585 3.82767C13.9597 4.08466 14.1825 4.48245 14.1825 5.07797H14.8475ZM10 5.14295H10.665C10.665 4.16711 10.2839 3.38803 9.68135 2.85899C9.09187 2.34138 8.32633 2.09304 7.58327 2.08519C6.84051 2.07735 6.07193 2.30941 5.4783 2.81587C4.87061 3.33433 4.48749 4.10684 4.48749 5.07797H5.15249H5.81749C5.81749 4.48245 6.0403 4.08466 6.34152 3.82767C6.6568 3.55869 7.1001 3.41016 7.56922 3.41512C8.03803 3.42007 8.48437 3.57791 8.8038 3.85839C9.11021 4.12744 9.335 4.53836 9.335 5.14295H10ZM3.55286 9.19444L4.01829 9.66942C4.40755 9.28797 4.93881 9.05389 5.52606 9.05389V8.38889V7.72389C4.57687 7.72389 3.71521 8.1043 3.08743 8.71947L3.55286 9.19444ZM17.2473 12.0141H16.5823C16.5823 13.204 15.6177 14.1686 14.4279 14.1686V14.8336V15.4986C16.3523 15.4986 17.9123 13.9385 17.9123 12.0141H17.2473ZM8.79167 12.4165V11.7515C8.46002 11.7515 8.14763 11.677 7.86868 11.5445L7.58333 12.1452L7.29799 12.7458C7.75149 12.9613 8.25847 13.0815 8.79167 13.0815V12.4165ZM10 12.1452L9.71465 11.5445C9.4357 11.677 9.12331 11.7515 8.79167 11.7515V12.4165V13.0815C9.32487 13.0815 9.83184 12.9613 10.2853 12.7458L10 12.1452ZM14.8344 5.16667H14.1694C14.1694 5.85626 13.771 6.45405 13.1888 6.7401L13.482 7.33695L13.7753 7.9338C14.7951 7.43272 15.4994 6.38256 15.4994 5.16667H14.8344ZM10 5.14295H9.335V9.99353H10H10.665V5.14295H10ZM10 9.99353H9.335V14.8441H10H10.665V9.99353H10ZM10 9.99353L10.5453 10.3741C10.566 10.3445 10.6529 10.245 10.7997 10.1558C10.9392 10.0709 11.1103 10.009 11.3077 10.009L11.3077 9.34396L11.3077 8.67896C10.3455 8.67896 9.69036 9.27525 9.45467 9.61295L10 9.99353Z";

const BRAIN_HIGH_PATH =
  "M3.57746 9.14006L4.04387 9.61406C4.17091 9.48906 4.24246 9.31829 4.24246 9.14006C4.24246 8.96183 4.17091 8.79106 4.04387 8.66605L3.57746 9.14006ZM5.15265 5.1067L5.24716 5.76495C5.576 5.71774 5.81955 5.43508 5.81764 5.10288L5.15265 5.1067ZM5.15249 5.07797L4.48747 5.07797L4.4875 5.08179L5.15249 5.07797ZM14.8475 5.07797L15.5125 5.08179V5.07797H14.8475ZM14.8473 5.1067L14.1824 5.10288C14.1805 5.43509 14.424 5.71774 14.7528 5.76495L14.8473 5.1067ZM16.4225 9.14006L15.9561 8.66605C15.8291 8.79106 15.7575 8.96183 15.7575 9.14006C15.7575 9.31829 15.8291 9.48906 15.9561 9.61406L16.4225 9.14006ZM15.4449 14.6301L15.2085 14.0085C14.9942 14.09 14.837 14.2762 14.7925 14.5011L15.4449 14.6301ZM4.5551 14.6301L5.20748 14.5011C5.16302 14.2762 5.00581 14.09 4.79149 14.0085L4.5551 14.6301ZM3.08743 8.71947C2.82511 8.97653 2.82084 9.39756 3.07789 9.65988C3.33494 9.9222 3.75597 9.92647 4.01829 9.66941L3.55286 9.19444L3.08743 8.71947ZM5.52606 9.05389C5.89333 9.05389 6.19106 8.75616 6.19106 8.38889C6.19106 8.02162 5.89333 7.72389 5.52606 7.72389V8.38889V9.05389ZM9.53457 10.3306C9.27225 10.5876 9.26798 11.0087 9.52503 11.271C9.78208 11.5333 10.2031 11.5376 10.4654 11.2805L10 10.8056L9.53457 10.3306ZM11.9732 10.665C12.3405 10.665 12.6382 10.3673 12.6382 10C12.6382 9.63273 12.3405 9.335 11.9732 9.335V10V10.665ZM17.9123 12.0141C17.9123 11.6468 17.6146 11.3491 17.2473 11.3491C16.88 11.3491 16.5823 11.6468 16.5823 12.0141H17.2473H17.9123ZM13.5049 13.9616C13.1731 13.804 12.7764 13.9451 12.6189 14.2769C12.4613 14.6086 12.6024 15.0053 12.9342 15.1629L13.2195 14.5622L13.5049 13.9616ZM7.86868 11.5445C7.53694 11.3869 7.14026 11.5281 6.98267 11.8598C6.82507 12.1915 6.96625 12.5882 7.29799 12.7458L7.58333 12.1452L7.86868 11.5445ZM10.2853 12.7458C10.6171 12.5882 10.7583 12.1915 10.6007 11.8598C10.4431 11.5281 10.0464 11.3869 9.71465 11.5445L10 12.1452L10.2853 12.7458ZM8.10085 6.17688C7.76911 6.33448 7.62793 6.73116 7.78552 7.0629C7.94312 7.39464 8.3398 7.53581 8.67154 7.37822L8.38619 6.77755L8.10085 6.17688ZM9.59453 7.17123C9.96179 7.17123 10.2595 6.8735 10.2595 6.50623C10.2595 6.13896 9.96179 5.84123 9.59453 5.84123V6.50623V7.17123ZM15.4994 5.16667C15.4994 4.7994 15.2017 4.50167 14.8344 4.50167C14.4671 4.50167 14.1694 4.7994 14.1694 5.16667H14.8344H15.4994ZM13.1888 6.7401C12.8592 6.90206 12.7232 7.30057 12.8852 7.6302C13.0472 7.95983 13.4457 8.09576 13.7753 7.9338L13.4821 7.33695L13.1888 6.7401ZM5.15249 5.07797L4.4875 5.08179L4.48766 5.11052L5.15265 5.1067L5.81764 5.10288L5.81747 5.07414L5.15249 5.07797ZM14.8473 5.1067L15.5123 5.11052L15.5125 5.08179L14.8475 5.07797L14.1825 5.07415L14.1824 5.10288L14.8473 5.1067ZM10 5.14295H9.335V14.8441H10H10.665V5.14295H10ZM4.5551 14.6301L3.90272 14.759C4.25542 16.5436 5.64061 17.7324 7.12679 17.8958C7.8764 17.9783 8.6507 17.7972 9.29938 17.2972C9.94755 16.7975 10.4211 16.0184 10.6493 14.9879L10 14.8441L9.35073 14.7003C9.17613 15.4888 8.84234 15.9702 8.48741 16.2438C8.133 16.517 7.70844 16.6218 7.27219 16.5738C6.38665 16.4764 5.45217 15.7392 5.20748 14.5011L4.5551 14.6301ZM10 14.8441L9.35073 14.9879C9.57891 16.0184 10.0524 16.7975 10.7006 17.2972C11.3493 17.7972 12.1236 17.9783 12.8732 17.8958C14.3594 17.7324 15.7446 16.5436 16.0973 14.759L15.4449 14.6301L14.7925 14.5011C14.5478 15.7392 13.6134 16.4764 12.7278 16.5738C12.2916 16.6218 11.867 16.517 11.5126 16.2438C11.1577 15.9702 10.8239 15.4888 10.6493 14.7003L10 14.8441ZM3.57746 9.14006L3.11104 8.66605C2.18352 9.57872 1.94758 11.0213 2.15576 12.2555C2.36354 13.4874 3.06106 14.7733 4.31871 15.2516L4.5551 14.6301L4.79149 14.0085C4.14378 13.7622 3.63213 13.0119 3.46724 12.0343C3.30276 11.0592 3.53068 10.119 4.04387 9.61406L3.57746 9.14006ZM5.15265 5.1067L5.05814 4.44845C3.73273 4.63874 2.69968 5.36578 2.28207 6.39936C1.85523 7.45578 2.14106 8.65961 3.11104 9.61406L3.57746 9.14006L4.04387 8.66605C3.39282 8.02542 3.32155 7.37692 3.51521 6.89761C3.71811 6.39545 4.28317 5.90335 5.24716 5.76495L5.15265 5.1067ZM16.4225 9.14006L16.889 9.61406C17.8589 8.65961 18.1448 7.45578 17.7179 6.39936C17.3003 5.36578 16.2673 4.63874 14.9419 4.44845L14.8473 5.1067L14.7528 5.76495C15.7168 5.90335 16.2819 6.39545 16.4848 6.89761C16.6785 7.37692 16.6072 8.02542 15.9561 8.66605L16.4225 9.14006ZM15.4449 14.6301L15.6813 15.2516C16.9389 14.7733 17.6365 13.4874 17.8442 12.2556C18.0524 11.0213 17.8165 9.57872 16.889 8.66605L16.4225 9.14006L15.9561 9.61406C16.4693 10.119 16.6972 11.0592 16.5328 12.0343C16.3679 13.0119 15.8562 13.7622 15.2085 14.0085L15.4449 14.6301ZM14.8475 5.07797H15.5125C15.5125 4.10684 15.1294 3.33433 14.5217 2.81587C13.9281 2.30941 13.1595 2.07735 12.4167 2.08519C11.6737 2.09304 10.9081 2.34139 10.3186 2.85899C9.71615 3.38803 9.335 4.16711 9.335 5.14295H10H10.665C10.665 4.53836 10.8898 4.12744 11.1962 3.85839C11.5156 3.57791 11.962 3.42007 12.4308 3.41512C12.8999 3.41017 13.3432 3.55869 13.6585 3.82767C13.9597 4.08466 14.1825 4.48245 14.1825 5.07797H14.8475ZM10 5.14295H10.665C10.665 4.16711 10.2839 3.38803 9.68135 2.85899C9.09187 2.34138 8.32633 2.09304 7.58327 2.08519C6.84051 2.07735 6.07193 2.30941 5.4783 2.81587C4.87061 3.33433 4.48749 4.10684 4.48749 5.07797H5.15249H5.81749C5.81749 4.48245 6.0403 4.08466 6.34152 3.82767C6.6568 3.55869 7.1001 3.41016 7.56922 3.41512C8.03803 3.42007 8.48437 3.57791 8.8038 3.85839C9.11021 4.12744 9.335 4.53836 9.335 5.14295H10ZM3.55286 9.19444L4.01829 9.66941C4.40755 9.28797 4.93881 9.05389 5.52606 9.05389V8.38889V7.72389C4.57687 7.72389 3.71521 8.1043 3.08743 8.71947L3.55286 9.19444ZM10 10.8056L10.4654 11.2805C10.8547 10.8991 11.3859 10.665 11.9732 10.665V10V9.335C11.024 9.335 10.1624 9.71541 9.53457 10.3306L10 10.8056ZM17.2473 12.0141H16.5823C16.5823 13.204 15.6177 14.1686 14.4279 14.1686V14.8336V15.4986C16.3523 15.4986 17.9123 13.9385 17.9123 12.0141H17.2473ZM14.4279 14.8336V14.1686C14.0962 14.1686 13.7838 14.0941 13.5049 13.9616L13.2195 14.5622L12.9342 15.1629C13.3877 15.3783 13.8947 15.4986 14.4279 15.4986V14.8336ZM8.79167 12.4165V11.7515C8.46002 11.7515 8.14763 11.677 7.86868 11.5445L7.58333 12.1452L7.29799 12.7458C7.75149 12.9613 8.25847 13.0815 8.79167 13.0815V12.4165ZM10 12.1452L9.71465 11.5445C9.4357 11.677 9.12331 11.7515 8.79167 11.7515V12.4165V13.0815C9.32487 13.0815 9.83184 12.9613 10.2853 12.7458L10 12.1452ZM8.38619 6.77755L8.67154 7.37822C8.95049 7.24571 9.26288 7.17123 9.59453 7.17123V6.50623V5.84123C9.06133 5.84123 8.55435 5.96145 8.10085 6.17688L8.38619 6.77755ZM14.8344 5.16667H14.1694C14.1694 5.85626 13.771 6.45405 13.1888 6.7401L13.4821 7.33695L13.7753 7.9338C14.7951 7.43272 15.4994 6.38256 15.4994 5.16667H14.8344Z";

const BRAIN_MAX_PATH =
  "M5.15265 5.1067L5.15249 5.07797C5.15249 1.94468 10 1.98209 10 5.14295M5.15265 5.1067C2.86325 5.43539 1.95642 7.54498 3.57746 9.14006C2.13674 10.5577 2.64974 13.9055 4.5551 14.6301M5.15265 5.1067C5.65427 5.10296 6.07518 5.23205 6.5 5.5M10 5.14295V14.8441M10 5.14295C10 1.98209 14.8475 1.94468 14.8475 5.07797L14.8473 5.1067C17.1367 5.43539 18.0436 7.54498 16.4225 9.14006M16.4225 9.14006C17.8633 10.5577 17.3503 13.9055 15.4449 14.6301M16.4225 9.14006C16.0155 9.55318 15.5515 9.8173 15 10M15.4449 14.6301C14.8475 17.6527 10.8056 18.4821 10 14.8441M15.4449 14.6301C14.7053 14.8875 13.936 14.9026 13.2195 14.5622M10 14.8441C9.19444 18.4821 5.15249 17.6527 4.5551 14.6301M4.5551 14.6301C5.30044 14.872 5.97165 14.8815 6.71286 14.6301M3.55286 9.19444C4.06138 8.69613 4.75784 8.38889 5.52606 8.38889M10 10.8056C10.5085 10.3072 11.2318 10 12 10M7 11C7.5 12.5 9.02282 12.6094 10 12.1452M8 7C8.5 6.5 9.59453 6.50623 9.59453 6.50623M14.8344 5.16667C14.8344 6.11941 14.2831 6.94338 13.482 7.33695";

export function CodexBrainIcon({
  effort,
  disabled = false,
  className,
}: {
  effort: ThinkingEffort;
  disabled?: boolean;
  className?: string;
}) {
  const effective = disabled ? "min" : effort;

  if (effective === "min") {
    return (
      <svg
        width={20}
        height={20}
        viewBox="0 0 20 20"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={className}
        aria-hidden="true"
      >
        <path
          d={BRAIN_MINIMAL_PATH}
          stroke="currentColor"
          strokeWidth={1.33}
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (effective === "max") {
    return (
      <svg
        width={20}
        height={20}
        viewBox="0 0 20 20"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={className}
        aria-hidden="true"
      >
        <path
          d={BRAIN_MAX_PATH}
          stroke="currentColor"
          strokeWidth={1.33}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  const d =
    effective === "low"
      ? BRAIN_LOW_PATH
      : effective === "med"
        ? BRAIN_MED_PATH
        : BRAIN_HIGH_PATH;

  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 20 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path d={d} fill="currentColor" />
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/*  Codex Trigger Effort Morph Label (4px edge mask + blur cross-fade)        */
/* -------------------------------------------------------------------------- */

function finishMorphAnimation(anim: Animation) {
  anim.onfinish = null;
  const target =
    anim.effect instanceof KeyframeEffect ? anim.effect.target : null;
  if (
    anim.playState !== "idle" &&
    target &&
    target.isConnected &&
    target.getClientRects().length > 0
  ) {
    try {
      anim.commitStyles();
    } catch {
      // ignore commitStyles errors in non-visual environments
    }
  }
  anim.cancel();
}

export function CodexEffortMorphLabel({
  activeId,
  options,
  disabledLabel = "常规",
  disabled = false,
  reducedMotion = false,
}: {
  activeId: ThinkingEffort;
  options: PowerEffortOption[];
  disabledLabel?: string;
  disabled?: boolean;
  reducedMotion?: boolean;
}) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const layersRef = useRef<HTMLSpanElement | null>(null);
  const animationsRef = useRef<Animation[]>([]);
  const prevStateRef = useRef<string | null>(null);

  const activeKey = disabled ? "off" : activeId;
  const currentOpt = options.find((o) => o.id === activeId);
  const currentText = disabled ? disabledLabel : (currentOpt?.short ?? "高思考");

  useLayoutEffect(() => {
    const container = containerRef.current;
    const layers = layersRef.current;
    if (!container || !layers) return;

    const nodes = Array.from(
      layers.querySelectorAll<HTMLElement>("[data-effort-key]"),
    );
    const activeNode = nodes.find((n) => n.dataset.effortKey === activeKey);
    if (!activeNode) return;

    const measuredWidth = parseFloat(getComputedStyle(activeNode).width);
    const stateKey = `${activeKey}:${Number.isFinite(measuredWidth) ? measuredWidth : 0}:${reducedMotion}`;
    if (prevStateRef.current === stateKey) return;

    const shouldAnimate =
      prevStateRef.current !== null &&
      !reducedMotion &&
      typeof container.animate === "function" &&
      Number.isFinite(measuredWidth) &&
      measuredWidth > 0;

    prevStateRef.current = stateKey;
    animationsRef.current.forEach(finishMorphAnimation);

    const targets: Array<[HTMLElement, Record<string, string>]> = [
      ...(Number.isFinite(measuredWidth) && measuredWidth > 0
        ? ([[container, { width: `${measuredWidth}px` }]] as Array<
            [HTMLElement, Record<string, string>]
          >)
        : []),
      ...nodes.map((node): [HTMLElement, Record<string, string>] => [
        node,
        {
          opacity: node === activeNode ? "1" : "0",
          filter: node === activeNode ? "blur(0px)" : "blur(4px)",
        },
      ]),
    ];

    if (!shouldAnimate) {
      for (const [el, styles] of targets) {
        Object.assign(el.style, styles);
      }
      animationsRef.current = [];
      return;
    }

    animationsRef.current = targets.flatMap(([el, nextStyles]) => {
      const computed = getComputedStyle(el);
      const fromStyles = Object.fromEntries(
        Object.keys(nextStyles).map((prop) => [
          prop,
          computed.getPropertyValue(prop),
        ]),
      );
      const anim = el.animate([fromStyles, nextStyles], {
        duration: 300,
        easing: "cubic-bezier(0.23, 1, 0.32, 1)",
        fill: "both",
      });
      anim.onfinish = () => finishMorphAnimation(anim);
      return [anim];
    });
  }, [activeKey, reducedMotion]);

  useLayoutEffect(() => {
    return () => {
      animationsRef.current.forEach((a) => a.cancel());
      animationsRef.current = [];
      prevStateRef.current = null;
    };
  }, []);

  return (
    <>
      <span data-testid="active-effort-badge" className="sr-only">
        {currentText}
      </span>
      <span
        ref={containerRef}
        className="codex-effort-label text-[11px] font-medium"
        aria-hidden="true"
      >
        <span className="codex-effort-viewport">
          <span ref={layersRef} className="codex-effort-layers">
            <span className="codex-effort-text" data-effort-key="off">
              {disabledLabel}
            </span>
            {options.map((opt) => (
              <span
                key={opt.id}
                className="codex-effort-text"
                data-effort-key={opt.id}
                data-max-effort={Boolean(opt.isMax)}
              >
                {opt.short}
              </span>
            ))}
          </span>
        </span>
      </span>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/*  Max / Ultra Triple Effects: WebGL 12-Blob Plasma + 14 Dust + 16 Burst     */
/* -------------------------------------------------------------------------- */

const VERTEX_SHADER_SRC = `
  attribute vec2 aPosition;
  varying vec2 vUv;
  void main() {
    vUv = aPosition * 0.5 + 0.5;
    gl_Position = vec4(aPosition, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER_SRC = `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform vec2 uResolution;

  const vec3 COLOR_1 = vec3(0.592, 0.388, 0.945);
  const vec3 COLOR_2 = vec3(0.831, 0.710, 0.953);
  const vec3 COLOR_3 = vec3(0.286, 0.000, 0.404);
  const vec3 COLOR_4 = vec3(0.145, 0.055, 0.478);
  const vec3 COLOR_5 = vec3(0.592, 0.000, 0.996);
  const vec3 COLOR_6 = vec3(0.780, 0.459, 0.914);
  const vec3 COLOR_7 = vec3(0.725, 0.576, 1.000);
  const vec3 COLOR_8 = vec3(0.400, 0.212, 0.820);
  const vec3 COLOR_9 = vec3(0.882, 0.690, 1.000);
  const vec3 COLOR_10 = vec3(0.498, 0.345, 0.957);
  const vec3 COLOR_11 = vec3(0.659, 0.275, 0.910);
  const vec3 COLOR_12 = vec3(0.212, 0.063, 0.400);

  float grain(vec2 uv) {
    vec2 grainUv = uv * uResolution * 0.5;
    return fract(sin(dot(grainUv + uTime, vec2(12.9898, 78.233))) * 43758.5453) * 2.0 - 1.0;
  }

  float fieldWeight(vec2 point, vec2 center) {
    return exp(-dot(point - center, point - center) * 12.0);
  }

  vec3 fieldColor(vec2 rawUv) {
    const float speed = 1.25;
    vec2 uv = vec2(rawUv.x, 0.40 + rawUv.y * 0.18);
    vec2 spatialScale = vec2(1.55, 1.0);
    vec2 point = uv * spatialScale;
    vec2 center1 = vec2(0.18 + sin(uTime * speed * 0.42) * 0.18, 0.36 + cos(uTime * speed * 0.50) * 0.42) * spatialScale;
    vec2 center2 = vec2(0.34 + cos(uTime * speed * 0.62) * 0.24, 0.62 + sin(uTime * speed * 0.47) * 0.38) * spatialScale;
    vec2 center3 = vec2(0.52 + sin(uTime * speed * 0.38) * 0.28, 0.30 + cos(uTime * speed * 0.58) * 0.36) * spatialScale;
    vec2 center4 = vec2(0.70 + cos(uTime * speed * 0.54) * 0.24, 0.68 + sin(uTime * speed * 0.41) * 0.36) * spatialScale;
    vec2 center5 = vec2(0.88 + sin(uTime * speed * 0.74) * 0.16, 0.36 + cos(uTime * speed * 0.64) * 0.40) * spatialScale;
    vec2 center6 = vec2(0.12 + cos(uTime * speed * 0.48) * 0.20, 0.72 + sin(uTime * speed * 0.70) * 0.30) * spatialScale;
    vec2 center7 = vec2(0.30 + sin(uTime * speed * 0.58) * 0.22, 0.44 + cos(uTime * speed * 0.52) * 0.42) * spatialScale;
    vec2 center8 = vec2(0.46 + cos(uTime * speed * 0.68) * 0.26, 0.72 + sin(uTime * speed * 0.56) * 0.32) * spatialScale;
    vec2 center9 = vec2(0.60 + sin(uTime * speed * 0.44) * 0.28, 0.26 + cos(uTime * speed * 0.60) * 0.38) * spatialScale;
    vec2 center10 = vec2(0.76 + cos(uTime * speed * 0.50) * 0.22, 0.54 + sin(uTime * speed * 0.66) * 0.40) * spatialScale;
    vec2 center11 = vec2(0.92 + sin(uTime * speed * 0.70) * 0.15, 0.66 + cos(uTime * speed * 0.46) * 0.30) * spatialScale;
    vec2 center12 = vec2(0.06 + cos(uTime * speed * 0.40) * 0.14, 0.32 + sin(uTime * speed * 0.60) * 0.40) * spatialScale;
    float weight1 = fieldWeight(point, center1) * (0.7 + 0.3 * sin(uTime * 0.91));
    float weight2 = fieldWeight(point, center2) * (0.7 + 0.3 * cos(uTime * 1.07));
    float weight3 = fieldWeight(point, center3) * (0.7 + 0.3 * sin(uTime * 0.76));
    float weight4 = fieldWeight(point, center4) * (0.7 + 0.3 * cos(uTime * 1.18));
    float weight5 = fieldWeight(point, center5) * (0.7 + 0.3 * sin(uTime * 1.03));
    float weight6 = fieldWeight(point, center6) * (0.7 + 0.3 * cos(uTime * 0.83));
    float weight7 = fieldWeight(point, center7) * (0.7 + 0.3 * sin(uTime * 1.24));
    float weight8 = fieldWeight(point, center8) * (0.7 + 0.3 * cos(uTime * 0.96));
    float weight9 = fieldWeight(point, center9) * (0.7 + 0.3 * sin(uTime * 1.11));
    float weight10 = fieldWeight(point, center10) * (0.7 + 0.3 * cos(uTime * 0.72));
    float weight11 = fieldWeight(point, center11) * (0.7 + 0.3 * sin(uTime * 1.29));
    float weight12 = fieldWeight(point, center12) * (0.7 + 0.3 * cos(uTime * 0.88));
    float totalWeight = max(
      weight1 + weight2 + weight3 + weight4 + weight5 + weight6 +
      weight7 + weight8 + weight9 + weight10 + weight11 + weight12,
      0.0001
    );
    vec3 color = (
      COLOR_1 * weight1 + COLOR_2 * weight2 + COLOR_3 * weight3 +
      COLOR_4 * weight4 + COLOR_5 * weight5 + COLOR_6 * weight6 +
      COLOR_7 * weight7 + COLOR_8 * weight8 + COLOR_9 * weight9 +
      COLOR_10 * weight10 + COLOR_11 * weight11 + COLOR_12 * weight12
    ) / totalWeight;
    color = mix(COLOR_4, color, 0.96);
    return pow(clamp(color, vec3(0.0), vec3(1.0)), vec3(0.9));
  }

  void main() {
    vec3 color = fieldColor(vUv);
    color += grain(vUv) * 0.012;
    color.r += sin(uTime * 0.5) * 0.02;
    color.g += cos(uTime * 0.7) * 0.02;
    color.b += sin(uTime * 0.6) * 0.02;
    color = pow(color, vec3(0.92));
    gl_FragColor = vec4(color, 1.0);
  }
`;

const QUAD_VERTS = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function CodexMaxFillWebGL({
  active,
  reveal,
  reducedMotion,
}: {
  active: boolean;
  reveal: boolean;
  reducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (
      typeof WebGLRenderingContext === "undefined" ||
      typeof ResizeObserver === "undefined"
    ) {
      return;
    }

    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl", {
        alpha: true,
        antialias: false,
        depth: false,
        powerPreference: "high-performance",
        stencil: false,
      });
    } catch {
      return;
    }
    if (!gl) return;

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vert || !frag) {
      if (vert) gl.deleteShader(vert);
      if (frag) gl.deleteShader(frag);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      return;
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(program);
      return;
    }

    const aPos = gl.getAttribLocation(program, "aPosition");
    const uRes = gl.getUniformLocation(program, "uResolution");
    const uTime = gl.getUniformLocation(program, "uTime");
    const startTime = performance.now();
    let rafId = 0;

    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTS, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const draw = (timeSec: number) => {
      if (!gl) return;
      gl.uniform1f(uTime, timeSec);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    const handleResize = () => {
      if (!gl) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(Math.round(rect.width), 1);
      const h = Math.max(Math.round(rect.height), 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uRes, w, h);
      draw(reducedMotion ? 0 : (performance.now() - startTime) / 1000);
    };

    const tick = (now: number) => {
      rafId = 0;
      draw((now - startTime) / 1000);
      rafId = window.requestAnimationFrame(tick);
    };

    const ro = new ResizeObserver(handleResize);
    handleResize();
    ro.observe(canvas);
    if (!reducedMotion) {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      gl?.deleteBuffer(buffer);
      gl?.deleteProgram(program);
    };
  }, [active, reducedMotion]);

  return (
    <span className="codex-max-fill" data-reveal={reveal} aria-hidden="true">
      <span className="codex-max-fill-mask">
        <canvas ref={canvasRef} className="codex-max-fill-canvas" />
      </span>
    </span>
  );
}

function pseudoRand(index: number, salt: number): number {
  const v = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

function sampleParticleMotion(rng: () => number) {
  const r1 = rng();
  const r2 = rng();
  return {
    durationScale: 0.8 + rng() * 1.2,
    horizontalOffset: Math.round((r1 - 0.5) * 8),
    y: Math.round(12 + (r2 - 0.5) * 14),
  };
}

function TrackParticleDot({
  active,
  index,
}: {
  active: boolean;
  index: number;
}) {
  const [motion, setMotion] = useState(() => {
    let salt = 1;
    return sampleParticleMotion(() => pseudoRand(index, salt++));
  });

  useEffect(() => {
    if (!active) return;
    let timerId = 0;
    const step = () => {
      const next = sampleParticleMotion(Math.random);
      setMotion(next);
      timerId = window.setTimeout(step, 1600 * next.durationScale);
    };
    const rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [active]);

  const baseLeftPct = Math.round(4 + pseudoRand(index, 14) * 92);
  const opacity = 0.4 + pseudoRand(index, 11) * 0.6;
  const scale = 0.5 + pseudoRand(index, 12) * 0.45;

  return (
    <span
      className="codex-track-particle"
      style={{
        left: `calc(${baseLeftPct}% + ${motion.horizontalOffset}px)`,
        top: `${motion.y}px`,
        opacity,
        transform: `translate(-50%, -50%) scale(${scale})`,
        transitionDuration: `${1.6 * motion.durationScale}s`,
      }}
    />
  );
}

function CodexMaxTrackParticles({ active }: { active: boolean }) {
  return (
    <span className="codex-max-particles" aria-hidden="true">
      {Array.from({ length: 14 }, (_, i) => (
        <TrackParticleDot key={i} active={active} index={i} />
      ))}
    </span>
  );
}

function CodexMaxBurst() {
  return (
    <span
      className="codex-max-burst"
      data-testid="codex-max-burst"
      aria-hidden="true"
    >
      {Array.from({ length: 16 }, (_, i) => (
        <span key={i} />
      ))}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/*  Particle Transmission Stream (Left -> Right)                              */
/* -------------------------------------------------------------------------- */

const STREAM_LANES = Array.from({ length: 16 }, (_, idx) => {
  const depth = idx % 3; // 0 slow bg, 1 mid, 2 fast fg
  const speedFactor = depth === 0 ? 1.25 : depth === 1 ? 1.0 : 0.78;
  const tailScale = depth === 2 ? 1.15 : depth === 1 ? 1.0 : 0.75;
  const heightPx = depth === 2 ? 2.2 : depth === 1 ? 1.8 : 1.4;
  const opacity = depth === 2 ? 0.95 : depth === 1 ? 0.75 : 0.52;
  const topPct = (16 + pseudoRand(idx, 31) * 68).toFixed(1);
  const delaySec = (-pseudoRand(idx, 7) * 3.0).toFixed(2);
  return { idx, speedFactor, tailScale, heightPx, opacity, topPct, delaySec };
});

function CodexTransmissionStream({
  effort,
  active,
}: {
  effort: ThinkingEffort;
  active: boolean;
}) {
  if (!active) return null;
  const cfg = TIER_VISUAL_CONFIG[effort];

  return (
    <span
      className="codex-transmission-stream"
      data-testid="codex-transmission-stream"
      data-tier={effort}
      aria-hidden="true"
    >
      {STREAM_LANES.slice(0, cfg.particleCount).map((lane) => (
        <span
          key={lane.idx}
          className="codex-stream-lane"
          style={{
            top: `${lane.topPct}%`,
            animationDuration: `${(cfg.particleDuration * lane.speedFactor).toFixed(2)}s`,
            animationDelay: `${lane.delaySec}s`,
          }}
        >
          <span
            className="codex-stream-comet"
            style={{
              width: `${Math.max(4, Math.round(cfg.particleTailPx * lane.tailScale))}px`,
              height: `${lane.heightPx}px`,
              opacity: lane.opacity,
              boxShadow: `0 0 6px ${cfg.colorVar}, 0 0 2px #ffffff`,
            }}
          />
        </span>
      ))}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/*  Max-Tier Fractal Lightning Overlay (Entry Discharge + Ambient Micro-Arcs) */
/* -------------------------------------------------------------------------- */

interface LightningBolt {
  main: Array<[number, number]>;
  branches: Array<Array<[number, number]>>;
}

interface ActiveBolt {
  bolt: LightningBolt;
  start: number;
  duration: number;
  isEntry: boolean;
}

function midpointDisplace(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  disp: number,
  depth: number,
  pts: Array<[number, number]>,
) {
  if (depth <= 0) {
    pts.push([x2, y2]);
    return;
  }
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2 + (Math.random() - 0.5) * 2 * disp;
  midpointDisplace(x1, y1, mx, my, disp * 0.54, depth - 1, pts);
  midpointDisplace(mx, my, x2, y2, disp * 0.54, depth - 1, pts);
}

function buildFractalBolt(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  disp: number,
  depth: number,
  branchCount: number,
): LightningBolt {
  const main: Array<[number, number]> = [[x1, y1]];
  midpointDisplace(x1, y1, x2, y2, disp, depth, main);
  const branches: Array<Array<[number, number]>> = [];
  for (let b = 0; b < branchCount; b++) {
    const idx = Math.floor(main.length * (0.25 + Math.random() * 0.5));
    const origin = main[idx];
    if (!origin) continue;
    const bx2 = origin[0] + (18 + Math.random() * 44);
    const by2 = Math.max(
      2,
      Math.min(22, origin[1] + (Math.random() - 0.5) * 16),
    );
    const bPts: Array<[number, number]> = [origin];
    midpointDisplace(origin[0], origin[1], bx2, by2, disp * 0.45, 3, bPts);
    branches.push(bPts);
  }
  return { main, branches };
}

function strokePolyline(
  ctx: CanvasRenderingContext2D,
  pts: Array<[number, number]>,
) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  ctx.stroke();
}

function CodexLightningOverlay({
  active,
  dischargeKey,
  reducedMotion,
}: {
  active: boolean;
  dischargeKey: number;
  reducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boltsRef = useRef<ActiveBolt[]>([]);
  const rafRef = useRef<number>(0);

  const triggerBolt = (isEntry: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      return;
    }
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const w = Math.max(rect.width, 160);
    const h = Math.max(rect.height, 24);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);

    const startX = isEntry ? 6 : w * (0.15 + Math.random() * 0.25);
    const endX = isEntry
      ? w - 8
      : Math.min(w - 8, startX + w * (0.35 + Math.random() * 0.48));
    const bolt = buildFractalBolt(
      startX,
      h * (0.32 + Math.random() * 0.36),
      endX,
      h * (0.32 + Math.random() * 0.36),
      isEntry ? 6.8 : 4.2,
      isEntry ? 5 : 4,
      isEntry ? 3 : 1,
    );

    boltsRef.current.push({
      bolt,
      start: performance.now(),
      duration: isEntry ? 420 : 230,
      isEntry,
    });

    if (rafRef.current === 0) {
      const render = (now: number) => {
        rafRef.current = 0;
        const target = canvasRef.current;
        if (!target) return;
        let c: CanvasRenderingContext2D | null = null;
        try {
          c = target.getContext("2d");
        } catch {
          return;
        }
        if (!c) return;

        const scale = Math.min(window.devicePixelRatio || 1, 2);
        c.setTransform(scale, 0, 0, scale, 0, 0);
        c.clearRect(0, 0, target.width / scale, target.height / scale);

        boltsRef.current = boltsRef.current.filter(
          (item) => now - item.start < item.duration,
        );

        for (const item of boltsRef.current) {
          const p = (now - item.start) / item.duration;
          let alpha: number;
          if (item.isEntry) {
            if (p < 0.22) alpha = 1.0 - p * 2.5;
            else if (p < 0.42) alpha = 0.35 + (p - 0.22) * 2.5;
            else alpha = Math.max(0, 0.85 * (1 - (p - 0.42) / 0.58));
          } else {
            alpha = Math.sin(p * Math.PI) * 0.85;
          }

          c.save();
          c.lineCap = "round";
          c.lineJoin = "round";
          c.strokeStyle = `rgba(168, 85, 247, ${(alpha * 0.72).toFixed(3)})`;
          c.lineWidth = item.isEntry ? 3.5 : 2.5;
          c.shadowColor = "rgba(168, 85, 247, 0.9)";
          c.shadowBlur = 10;
          strokePolyline(c, item.bolt.main);
          for (const br of item.bolt.branches) {
            c.lineWidth = 1.6;
            strokePolyline(c, br);
          }

          c.shadowBlur = 3;
          c.shadowColor = "#ffffff";
          c.strokeStyle = `rgba(245, 243, 255, ${Math.min(1, alpha * 1.1).toFixed(3)})`;
          c.lineWidth = item.isEntry ? 1.25 : 0.95;
          strokePolyline(c, item.bolt.main);
          for (const br of item.bolt.branches) {
            c.lineWidth = 0.7;
            strokePolyline(c, br);
          }
          c.restore();
        }

        if (boltsRef.current.length > 0) {
          rafRef.current = window.requestAnimationFrame(render);
        }
      };
      rafRef.current = window.requestAnimationFrame(render);
    }
  };

  useEffect(() => {
    if (!active || reducedMotion) {
      boltsRef.current = [];
      return;
    }
    if (dischargeKey > 0) {
      triggerBolt(true);
    }
  }, [active, dischargeKey, reducedMotion]);

  useEffect(() => {
    if (!active || reducedMotion) return;
    let timerId = 0;
    const scheduleAmbient = () => {
      const delay = 1600 + Math.random() * 1800;
      timerId = window.setTimeout(() => {
        triggerBolt(false);
        scheduleAmbient();
      }, delay);
    };
    scheduleAmbient();

    return () => {
      window.clearTimeout(timerId);
      if (rafRef.current !== 0) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      boltsRef.current = [];
    };
  }, [active, reducedMotion]);

  if (!active || reducedMotion) return null;

  return (
    <canvas
      ref={canvasRef}
      data-testid="codex-lightning-canvas"
      className="codex-lightning-canvas"
      aria-hidden="true"
    />
  );
}

/* -------------------------------------------------------------------------- */
/*  Codex Power Slider (Edge-Compensated Track + Drag + Wheel + Keyboard)     */
/* -------------------------------------------------------------------------- */

const THUMB_DIAMETER = 28;
const THUMB_BORDER = 1;
const THUMB_RADIUS_EFF = THUMB_DIAMETER / 2 - THUMB_BORDER; // 13px
const WHEEL_STEP_PX = 30;
const WHEEL_RESET_MS = 160;
const DRAG_THRESHOLD_PX = 4;

function thumbEdgeOffset(pct: number): number {
  return THUMB_RADIUS_EFF - (pct / 50) * THUMB_RADIUS_EFF;
}

function thumbLeftCss(pct: number): string {
  return `calc(${pct}% + ${thumbEdgeOffset(pct)}px)`;
}

function rangeCompensation(pct: number, maxIdx: number): number {
  if (maxIdx <= 0) return 0;
  const stepPct = 100 / maxIdx;
  const edgeRatio = Math.min(pct / stepPct, (100 - pct) / stepPct, 1);
  return thumbEdgeOffset(pct) * edgeRatio;
}

function rangeTransformCss(pct: number, maxIdx: number): string {
  if (maxIdx <= 0) return "translateX(-100%)";
  return `translateX(calc(${pct - 100}% + ${rangeCompensation(pct, maxIdx)}px))`;
}

export function CodexPowerSlider({
  options,
  value,
  enabled,
  onChange,
  onDragToMax,
  reducedMotion = false,
}: {
  options: PowerEffortOption[];
  value: ThinkingEffort;
  enabled: boolean;
  onChange: (effort: ThinkingEffort) => void;
  onDragToMax?: () => void;
  reducedMotion?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const wheelStateRef = useRef({ accumulatedDelta: 0, lastEventTime: 0 });
  const dragSessionRef = useRef<{
    startX: number;
    startY: number;
    trackStart: number;
    trackWidth: number;
    thumbOffset: number;
    didMove: boolean;
    enteredMaxNotified: boolean;
  } | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [dragFloat, setDragFloat] = useState<number | null>(null);
  const [isPointerDown, setIsPointerDown] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isThumbHovered, setIsThumbHovered] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [maxBurstKey, setMaxBurstKey] = useState(0);

  const statusId = useId();
  const maxIdx = Math.max(options.length - 1, 0);
  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  const activeOpt = options[activeIdx] ?? options[0];
  const isMax = enabled && Boolean(activeOpt?.isMax);

  const visualIndex = dragFloat ?? activeIdx;
  const pct = maxIdx <= 0 ? 0 : (Math.max(visualIndex, 0) / maxIdx) * 100;

  const prevIsMaxRef = useRef(isMax);
  useEffect(() => {
    if (isMax && !prevIsMaxRef.current && !reducedMotion) {
      setMaxBurstKey((k) => k + 1);
    } else if (!isMax) {
      setMaxBurstKey(0);
    }
    prevIsMaxRef.current = isMax;
  }, [isMax, reducedMotion]);

  const selectByIndex = (nextIdx: number, fromDrag = false) => {
    const clamped = Math.max(0, Math.min(nextIdx, maxIdx));
    const target = options[clamped];
    if (!target) return;
    if (target.isMax && fromDrag && dragSessionRef.current) {
      if (!dragSessionRef.current.enteredMaxNotified) {
        dragSessionRef.current.enteredMaxNotified = true;
        onDragToMax?.();
      }
    } else if (!target.isMax && dragSessionRef.current) {
      dragSessionRef.current.enteredMaxNotified = false;
    }
    if (target.id !== value || !enabled) {
      onChangeRef.current(target.id);
    }
  };

  // Native non-passive wheel listener to cycle effort stops smoothly
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || maxIdx <= 0) return;
      e.preventDefault();
      e.stopPropagation();

      let delta =
        Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
      if (
        "webkitDirectionInvertedFromDevice" in e &&
        (e as WheelEvent & { webkitDirectionInvertedFromDevice?: boolean })
          .webkitDirectionInvertedFromDevice === true
      ) {
        delta *= -1;
      }
      const normalized =
        e.deltaMode === WheelEvent.DOM_DELTA_PIXEL
          ? delta
          : Math.sign(delta) * WHEEL_STEP_PX;
      if (normalized === 0) return;

      const state = wheelStateRef.current;
      if (
        e.timeStamp - state.lastEventTime > WHEEL_RESET_MS ||
        Math.sign(normalized) !== Math.sign(state.accumulatedDelta)
      ) {
        state.accumulatedDelta = 0;
      }
      state.lastEventTime = e.timeStamp;
      state.accumulatedDelta += normalized;
      if (Math.abs(state.accumulatedDelta) < WHEEL_STEP_PX) return;

      const step = Math.sign(state.accumulatedDelta);
      state.accumulatedDelta -= step * WHEEL_STEP_PX;
      const curIdx = Math.max(
        0,
        options.findIndex((o) => o.id === value),
      );
      const nextIdx = Math.max(0, Math.min(curIdx + step, maxIdx));
      const target = options[nextIdx];
      if (target && (target.id !== value || !enabled)) {
        onChangeRef.current(target.id);
      }
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [enabled, maxIdx, options, value]);

  const endPointerSession = () => {
    dragSessionRef.current = null;
    setDragFloat(null);
    setIsPointerDown(false);
    setIsDragging(false);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || maxIdx <= 0) return;
    const root = rootRef.current;
    if (!root) return;

    const rect = root.getBoundingClientRect();
    const scale = root.offsetWidth > 0 ? rect.width / root.offsetWidth : 1;
    const pad = THUMB_RADIUS_EFF * scale;
    const trackStart = rect.left + pad;
    const trackWidth = Math.max(rect.width - 2 * pad, 1);

    // If user clicked directly on a tick button, let tick onClick handle snap
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest("[data-slider-tick]")) {
      return;
    }

    e.preventDefault();
    root.focus({ preventScroll: true });
    if (typeof root.setPointerCapture === "function") {
      try {
        root.setPointerCapture(e.pointerId);
      } catch {
        // ignore pointer capture failures in synthetic test events
      }
    }

    const currentPct = maxIdx <= 0 ? 0 : (activeIdx / maxIdx) * 100;
    const currentThumbX = trackStart + (currentPct / 100) * trackWidth;
    const clickedNearThumb = Math.abs(e.clientX - currentThumbX) <= 18;
    const thumbOffset = clickedNearThumb ? e.clientX - currentThumbX : 0;

    dragSessionRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      trackStart,
      trackWidth,
      thumbOffset,
      didMove: false,
      enteredMaxNotified: isMax,
    };
    setIsPointerDown(true);

    if (!clickedNearThumb) {
      const floatIdx = Math.max(
        0,
        Math.min(((e.clientX - trackStart) / trackWidth) * maxIdx, maxIdx),
      );
      setDragFloat(floatIdx);
      selectByIndex(Math.round(floatIdx), true);
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || maxIdx <= 0) return;
    if (e.buttons === 0) {
      endPointerSession();
      return;
    }

    if (
      !session.didMove &&
      (e.clientX - session.startX) ** 2 + (e.clientY - session.startY) ** 2 >=
        DRAG_THRESHOLD_PX ** 2
    ) {
      session.didMove = true;
      setIsDragging(true);
    }

    if (session.didMove) {
      const floatIdx = Math.max(
        0,
        Math.min(
          ((e.clientX - session.trackStart - session.thumbOffset) /
            session.trackWidth) *
            maxIdx,
          maxIdx,
        ),
      );
      setDragFloat(floatIdx);
      selectByIndex(Math.round(floatIdx), true);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      setKeyboardFocused(true);
      selectByIndex(activeIdx - 1);
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setKeyboardFocused(true);
      selectByIndex(activeIdx + 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      setKeyboardFocused(true);
      selectByIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      setKeyboardFocused(true);
      selectByIndex(maxIdx);
    }
  };

  const thumbExpanded = !reducedMotion && (isThumbHovered || isPointerDown);
  const effortState = enabled ? value : "off";
  const tierCfg = TIER_VISUAL_CONFIG[value];

  return (
    <div
      className="codex-slider-container"
      data-effort={effortState}
      data-keyboard-focused={keyboardFocused}
      data-model-picker-power-slider=""
    >
      <span id={statusId} role="status" aria-live="polite" className="sr-only">
        {enabled
          ? `${activeOpt?.short ?? ""}，第 ${activeIdx + 1} 档，共 ${options.length} 档`
          : "扩展思考已关闭"}
      </span>

      <div
        ref={rootRef}
        role="slider"
        tabIndex={0}
        aria-label="思考强度"
        aria-describedby={statusId}
        aria-valuemin={0}
        aria-valuemax={maxIdx}
        aria-valuenow={activeIdx}
        aria-valuetext={enabled ? activeOpt?.short : "常规"}
        data-testid="effort-slider-rail"
        data-reasoning-slider="true"
        data-effort={effortState}
        data-dragging={isDragging}
        data-pointer-down={isPointerDown}
        data-highlighted={isMax}
        data-disabled={!enabled}
        data-reduced-motion={reducedMotion}
        className="codex-slider-root"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPointerSession}
        onPointerCancel={endPointerSession}
        onLostPointerCapture={endPointerSession}
        onKeyDown={handleKeyDown}
        onFocus={(e) => {
          setKeyboardFocused(e.currentTarget.matches(":focus-visible"));
        }}
        onBlur={() => {
          setKeyboardFocused(false);
          endPointerSession();
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Capsule Track */}
        <div className="codex-slider-track">
          {/* Active Tier Color Fill + Particle Transmission Stream + Max WebGL */}
          <span
            aria-hidden="true"
            className="codex-slider-range"
            style={{
              background: enabled
                ? tierCfg.gradientVar
                : "var(--effort-min-grad)",
              transform: enabled
                ? rangeTransformCss(pct, maxIdx)
                : "translateX(-100%)",
            }}
          >
            {isMax && (
              <span className="codex-max-effects">
                <CodexMaxFillWebGL
                  active={isMax}
                  reveal={!reducedMotion && maxBurstKey > 0}
                  reducedMotion={reducedMotion}
                />
                {!reducedMotion && <CodexMaxTrackParticles active={isMax} />}
              </span>
            )}
            {enabled && !reducedMotion && (
              <CodexTransmissionStream effort={value} active={enabled} />
            )}
          </span>

          {/* Max-Tier Fractal Lightning Canvas & Entry Flash */}
          {isMax && !reducedMotion && (
            <CodexLightningOverlay
              active={isMax}
              dischargeKey={maxBurstKey}
              reducedMotion={reducedMotion}
            />
          )}
          {isMax && maxBurstKey > 0 && !reducedMotion && (
            <span
              key={maxBurstKey}
              className="codex-track-flash"
              aria-hidden="true"
            />
          )}

          {/* Tick Dots Rail */}
          <div className="codex-slider-tick-rail">
            {options.map((opt, idx) => {
              const tickPct = maxIdx <= 0 ? 0 : (idx / maxIdx) * 100;
              const selected = enabled && idx <= activeIdx;
              return (
                <button
                  key={opt.id}
                  type="button"
                  tabIndex={-1}
                  data-slider-tick="true"
                  data-testid={`effort-stop-${opt.id}`}
                  data-selected={selected}
                  aria-label={opt.short}
                  title={`${opt.short}：${opt.desc}`}
                  className="codex-slider-tick"
                  style={{ left: thumbLeftCss(tickPct) }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (opt.isMax && !isMax) {
                      onDragToMax?.();
                    }
                    onChange(opt.id);
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* Floating White Thumb + Max Bolt Badge + 16-Particle Radial Max Burst */}
        <div className="codex-slider-thumb-rail" aria-hidden="true">
          <span
            className="codex-slider-thumb-pos"
            style={{ left: thumbLeftCss(enabled ? pct : 0) }}
          >
            {isMax && maxBurstKey > 0 && !reducedMotion && (
              <CodexMaxBurst key={maxBurstKey} />
            )}
            <span
              className="codex-slider-thumb-spring"
              data-expanded={thumbExpanded}
              onPointerEnter={() => setIsThumbHovered(true)}
              onPointerLeave={() => setIsThumbHovered(false)}
            >
              <span className="codex-slider-thumb">
                <svg
                  className="codex-thumb-bolt"
                  data-testid="codex-thumb-bolt"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M11.9125 21.4125C11.5292 21.8625 11.0292 22.0958 10.4125 22.1125C9.79586 22.1291 9.29586 21.9208 8.91252 21.4875C8.53752 21.0541 8.45836 20.4541 8.67503 19.6875L9.68752 16H4.57502C4.00836 16 3.56669 15.8375 3.25002 15.5125C2.93336 15.1791 2.77502 14.7791 2.77502 14.3125C2.77502 13.8375 2.92919 13.4125 3.23752 13.0375L12.1375 2.47497C12.5209 2.02497 13.0209 1.79164 13.6375 1.77497C14.2542 1.75831 14.75 1.96664 15.125 2.39997C15.5084 2.83331 15.5917 3.43331 15.375 4.19997L14.3125 7.99998H19.425C19.9917 7.99998 20.4334 8.16664 20.75 8.49997C21.075 8.83331 21.2375 9.23748 21.2375 9.71247C21.2375 10.1791 21.0792 10.5958 20.7625 10.9625L11.9125 21.4125Z"
                    fill="currentColor"
                  />
                </svg>
              </span>
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
