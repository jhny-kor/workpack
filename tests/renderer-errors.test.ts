import {describe,expect,it} from 'vitest';
import {errMsg} from '../src/renderer/util';

describe('사용자 오류 안내',()=>{
  it('Electron 내부 채널 접두사를 숨기고 한국어 원인만 표시한다',()=>{
    expect(errMsg(new Error("Error invoking remote method 'workpack:invoke': Error: 암호가 잘못되었거나 업무 파일이 변조되었습니다."))).toBe('암호가 잘못되었거나 업무 파일이 변조되었습니다.');
    expect(errMsg(new Error("Error invoking remote method 'workpack:invoke': 작업을 취소했습니다."))).toBe('작업을 취소했습니다.');
  });
  it('일반 오류 내용은 유지하고 알 수 없는 오류는 한국어로 안내한다',()=>{
    expect(errMsg(new Error('파일을 찾을 수 없습니다.'))).toBe('파일을 찾을 수 없습니다.');
    expect(errMsg(undefined)).toBe('알 수 없는 오류가 발생했습니다.');
    expect(errMsg(new Error("Error invoking remote method 'workpack:invoke': Error: "))).toBe('알 수 없는 오류가 발생했습니다.');
  });
});
