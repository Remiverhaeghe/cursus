import './stimulus_bootstrap.js';
import './styles/app.css';

// Un tableau qui défile dans sa carte (petit écran) doit pouvoir défiler au clavier
function rendreTableauxAtteignables() {
    for (const vTable of document.querySelectorAll('table')) {
        if (vTable.scrollWidth > vTable.clientWidth) {
            vTable.tabIndex = 0;
        } else {
            vTable.removeAttribute('tabindex');
        }
    }
}

rendreTableauxAtteignables();
window.addEventListener('resize', rendreTableauxAtteignables);
