let wordsDisplay, translation = {words: ""}

const initWordCount = () => {
    // check if jQuery is already initialized
    if (typeof $ === 'undefined') {
        setTimeout(initWordCount, 500);
        return;
    }

    wordsDisplay = $('<span style="padding: 5px"/>')
    translation.words = $("#gc-utils-editor-count-words").data("gc-translation-words")

    displayWordCount()
    setInterval(displayWordCount, 500)
}

// The toolbar may be rendered late or again, so the display is added whenever it is missing
const attachWordsDisplay = () => {
    if (wordsDisplay[0].isConnected) {
        return
    }

    let buttonBar = $('.rc-md-navigation > .navigation-nav.left > div.button-wrap').first()
    buttonBar.append('<span class="rc-md-divider"/>').append(wordsDisplay)
}

// from http://stackoverflow.com/a/18679657/527718, but slightly improved
const countWords = s => {
    s = s.replace(/\n /, '\n') // exclude newline with a start spacing
    s = s.replace(/\n/g, ' ') // replace newline with space
    s = s.replace(/(^\s*)|(\s*$)/gi, '') // exclude  start and end white-space
    s = s.replace(/[ ]{2,}/gi, ' ') // 2 or more space to 1
    if (s === '') {
        return 0
    } else {
        return s.split(' ').length
    }
};

const displayWordCount = () => {
    attachWordsDisplay()
    let logText = $("#gc-md-editor_md").text()
    let wordCount = countWords(logText)
    wordsDisplay.text(wordCount + translation.words)
}

initWordCount()
