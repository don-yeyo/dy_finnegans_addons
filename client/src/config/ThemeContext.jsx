import React, { createContext, useContext, useState, useEffect } from 'react';

const DEFAULT_THEME_CONTEXT = {
    theme: 'light',
    toggleTheme: () => {}
};

const ThemeContext = (import.meta.hot?.data?.ThemeContext) || createContext(DEFAULT_THEME_CONTEXT);
if (import.meta.hot) {
    import.meta.hot.data.ThemeContext = ThemeContext;
}

export const ThemeProvider = ({ children }) => {
    const [theme, setTheme] = useState(localStorage.getItem('theme') || 'light');

    useEffect(() => {
        document.body.className = theme === 'dark' ? 'dark-theme' : '';
        localStorage.setItem('theme', theme);
    }, [theme]);

    const toggleTheme = () => {
        setTheme(prev => (prev === 'light' ? 'dark' : 'light'));
    };

    return (
        <ThemeContext.Provider value={{ theme, toggleTheme }}>
            {children}
        </ThemeContext.Provider>
    );
};

export const useTheme = () => {
    const context = useContext(ThemeContext);
    return context || DEFAULT_THEME_CONTEXT;
};
