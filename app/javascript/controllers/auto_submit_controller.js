import { Controller } from "@hotwired/stimulus"

export default class extends Controller {
    connect() {
        this.timeout = null
    }

    submit() {
        clearTimeout(this.timeout)
        this.timeout = setTimeout(() => {
            this.element.requestSubmit()
        }, 10)
    }

    disconnect() {
        clearTimeout(this.timeout)
    }
}