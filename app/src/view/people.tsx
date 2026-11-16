/**
 * Searchable "add people" picker: everyone with an account who isn't in the
 * album yet, as tickable rows, plus what they can do. Used in album settings
 * and as the second step of "New album". src/client/people.ts brings it to life.
 */
export function PeoplePicker (props: { id: string, label: string }) {
  return (
    <div class="add-person" id={props.id} data-people-picker hidden>
      <label class="field">
        <span>{props.label}</span>
        <input data-pick-search type="search" placeholder="Search by name or email" autoComplete="off"
               aria-controls={props.id + '-list'} enterkeyhint="search"/>
      </label>
      <ul class="people-pick" id={props.id + '-list'} data-pick-list aria-label="People you can add"></ul>
      <p class="people-pick-empty muted" data-pick-empty hidden></p>
      <div class="add-person-row">
        <div class="segmented segmented-sm" role="radiogroup" aria-label="What they can do">
          <label><input type="radio" name={props.id + '-role'} value="editor" checked/><span>Can add photos</span></label>
          <label><input type="radio" name={props.id + '-role'} value="viewer"/><span>View only</span></label>
        </div>
        <button class="btn btn-secondary" type="button" data-pick-add disabled>Pick people to add</button>
      </div>
    </div>
  )
}
