import type {AppSettings,ApiProvider} from './contracts';
export const API_PROVIDERS:Record<ApiProvider,{label:string;baseUrl:string;keyExample:string;modelExample:string}>={
  openai:{label:'OpenAI',baseUrl:'https://api.openai.com/v1',keyExample:'예: sk-… (발급받은 키 입력)',modelExample:'예: 사용 가능한 모델 ID'},
  anthropic:{label:'Anthropic',baseUrl:'https://api.anthropic.com/v1',keyExample:'예: sk-ant-… (발급받은 키 입력)',modelExample:'예: 사용 가능한 Claude 모델 ID'},
  google:{label:'Google Gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',keyExample:'예: Google AI Studio에서 발급받은 Gemini API 키',modelExample:'예: 사용 가능한 Gemini 모델 ID'},
  local:{label:'로컬',baseUrl:'',keyExample:'예: 서버에서 발급받은 키 (없는 경우 비워 둠)',modelExample:'예: 사내 Qwen 또는 로컬 모델 ID'},
};
export const apiProvider=(settings:AppSettings):ApiProvider=>settings.apiProvider??'local';
export const subscriptionMode=(settings:AppSettings)=>settings.connectionMode==='subscription';
export const apiBaseUrl=(settings:AppSettings)=>settings.baseUrl.trim()||API_PROVIDERS[apiProvider(settings)].baseUrl;
export const requiresExternalConsent=(settings:AppSettings)=>subscriptionMode(settings)||apiProvider(settings)!=='local';
export const aiConfigured=(settings:AppSettings&{hasApiKey?:boolean})=>subscriptionMode(settings)?!!settings.subscriptionProvider&&settings.allowExternalAi===true:!!apiBaseUrl(settings)&&!!settings.model.trim()&&(settings.apiProvider==='local'||!!settings.hasApiKey)&&(!requiresExternalConsent(settings)||settings.allowExternalAi===true);
