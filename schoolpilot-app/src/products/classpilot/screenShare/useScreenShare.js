import { createContext, useContext } from 'react';
import { IDLE } from './teacherShare';

const nothing = () => {};
export const ScreenShareContext = createContext({ share: IDLE, start: nothing, show: nothing, stop: nothing, dismiss: nothing });

export const useScreenShare = () => useContext(ScreenShareContext);
